// Hosted-mode routes: workspace creation, the console API under /api/ws/*, the per-workspace gateway
// at POST /mcp/:id and the per-workspace event stream at GET /events/:id.
//
// Authentication: `Authorization: Bearer uiw1.<id>.<secret>`. The secret is checked by keyed hash with a
// constant-time compare (verifyWorkspaceKey); nothing here reads or sets a cookie, and no log line,
// error body or event carries a key. Every store handle comes from `store.scope(id)` for the id the key
// proved, so a request can only reach its own workspace.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Authority } from '@uninvited/authority';
import {
  BodyError,
  ConsoleError,
  createHostedApprovals,
  createHostedBackend,
  createHostedConsoleRoutes,
  createHostedWorkspace,
  createMcpHandler,
  createWorkspaceGateways,
  errorResult,
  hashWorkspaceKey,
  matchRoute,
  parseWorkspaceKey,
  readJsonBody,
  rotateWorkspaceKey,
  verifyWorkspaceKey,
} from '@uninvited/gateway/hosted';
import type { GatewayEvent, HostedDemo, RouteDef, WorkspaceGateways, WorkspaceStore } from '@uninvited/gateway/hosted';
import type { HostedConfig } from '../config.js';
import { isLoopbackHost } from '../config.js';
import { parseHostPort } from '../hosts.js';
import type { GroupLimit, RateLimiter } from '../rate-limit.js';

/** Pieces main.ts builds (store, authority, demo) and tests replace. */
export interface HostedRuntime {
  store: WorkspaceStore;
  authority: Authority;
  demo?: HostedDemo;
  /** Test seams only; main.ts leaves both unset, which selects the DNS-pinned production paths. */
  webhookFetch?: typeof fetch;
  resolver?: (hostname: string) => Promise<readonly string[]>;
}

export interface HostedRoutesOptions {
  hosted: HostedConfig;
  allowedHosts: readonly string[];
  runtime: HostedRuntime;
  limiter: RateLimiter;
  now: () => number;
  clientIp: (req: IncomingMessage) => string;
  keepAliveMs: number;
  /** Idle sweep period. 0 disables the timer (tests call `sweep()`). Default 60 s. */
  sweepMs?: number;
}

export interface RouteNote {
  route: string;
  sandbox?: string;
}

export interface HostedRoutes {
  /** Handles the request if it is a hosted path and returns true; false leaves it to the caller. */
  handle(req: IncomingMessage, res: ServerResponse, path: string, note: RouteNote): Promise<boolean>;
  /** Deletes workspaces idle past the TTL and closes idle gateways. Returns the number deleted. */
  sweep(): Promise<number>;
  close(): Promise<void>;
}

/** Rate-limit groups the hosted routes use. Merge into the limiter's groups. */
export function hostedRateGroups(h: HostedConfig): Record<string, GroupLimit> {
  return {
    // Burst of WORKSPACE_CREATE_MAX per client IP, then one more per minute.
    workspace: { capacity: h.createMax, refillPerMinute: 1 },
    wsapi: { capacity: 300, refillPerMinute: 300 },
    wsmcp: { capacity: h.callsPerMinute, refillPerMinute: h.callsPerMinute },
  };
}

export const MCP_BODY_LIMIT = 1024 * 1024;
export const CREATE_BODY_LIMIT = 1024;
export const MAX_STREAMS_PER_WORKSPACE = 4;
const MAX_LIVE_STREAMS_GLOBAL = 100;
const MAX_EVENT_STREAMS_GLOBAL = 100;
const MAX_EVENT_BUFFER_BYTES = 256 * 1024;
const TOUCH_EVERY_MS = 60_000;
const GATEWAY_IDLE_MS = 600_000;
const ID_SHAPE = /^[A-Za-z0-9_-]{16}$/;
const MCP_PATH = /^\/mcp\/([^/]+)$/;
const EVENTS_PATH = /^\/events\/([^/]+)$/;

function json(res: ServerResponse, status: number, body?: unknown, extra: Record<string, string | number> = {}): void {
  if (body === undefined) {
    res.writeHead(status, { 'Cache-Control': 'no-store', ...extra });
    res.end();
    return;
  }
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    ...extra,
  });
  res.end(text);
}
const fail = (res: ServerResponse, status: number, code: string, extra: Record<string, string | number> = {}): void =>
  json(res, status, { error: code }, extra);

function bearer(req: IncomingMessage): string | undefined {
  const h = req.headers.authorization;
  if (typeof h !== 'string') return undefined;
  return /^Bearer (\S+)$/.exec(h)?.[1];
}

function sseLine(e: GatewayEvent): string {
  const o: Record<string, string> = { kind: e.kind, ts: e.ts };
  if (e.alias !== undefined) o['alias'] = e.alias;
  if (e.tool !== undefined) o['tool'] = e.tool;
  if (e.reason !== undefined) o['reason'] = e.reason;
  return `data: ${JSON.stringify(o)}\n\n`;
}

type Auth = { ok: true; id: string; lastSeenMs: number } | { ok: false; status: 401 | 404 };

export function createHostedRoutes(o: HostedRoutesOptions): HostedRoutes {
  const { hosted, runtime, limiter, now } = o;
  const { store, authority } = runtime;
  const keys = hosted.keys;
  const allowedHostnames = [...new Set(o.allowedHosts.map((h) => parseHostPort(h)?.hostname).filter((h): h is string => h !== undefined))];
  // Equalizes work for an unknown id, so timing does not separate "no such workspace" from "wrong key".
  const dummyHash = hashWorkspaceKey(keys, 'no-such-workspace');
  const gateways: WorkspaceGateways = createWorkspaceGateways({
    store,
    keys,
    authority,
    idleMs: GATEWAY_IDLE_MS,
    clockMs: now,
    ...(runtime.demo === undefined ? {} : { demo: runtime.demo }),
    ...(runtime.webhookFetch === undefined ? {} : { webhookFetch: runtime.webhookFetch }),
  });
  const consoleRoutes: RouteDef[] = createHostedConsoleRoutes({ heartbeatMs: o.keepAliveMs, maxLiveStreams: MAX_LIVE_STREAMS_GLOBAL });
  const liveStreams = new Map<string, number>();
  const eventStreams = new Map<string, number>();
  let openEventStreams = 0;

  async function authenticate(req: IncomingMessage): Promise<Auth> {
    const token = bearer(req);
    const parsed = token === undefined ? undefined : parseWorkspaceKey(token);
    if (parsed === undefined) return { ok: false, status: 401 };
    const rec = await store.find(parsed.id);
    const matches = verifyWorkspaceKey(keys, parsed.secret, rec?.keyHash ?? dummyHash);
    if (rec === undefined) return { ok: false, status: 404 };
    if (!matches) return { ok: false, status: 401 };
    return { ok: true, id: rec.id, lastSeenMs: rec.lastSeenMs };
  }

  async function touch(id: string, lastSeenMs: number): Promise<void> {
    const t = now();
    if (t - lastSeenMs < TOUCH_EVERY_MS) return;
    try {
      await store.scope(id).touch(t);
    } catch {
      // The workspace vanished between lookup and touch; the request fails on its own next step.
    }
  }

  function baseUrl(req: IncomingMessage): string {
    if (hosted.publicBaseUrl !== undefined) return hosted.publicBaseUrl;
    // The Host header already passed the allow-list; loopback is plain http, everything else https.
    const host = req.headers.host ?? '';
    const name = parseHostPort(host)?.hostname ?? '';
    return `${isLoopbackHost(name) ? 'http' : 'https'}://${host}`;
  }

  async function readObject(req: IncomingMessage, limit: number): Promise<Record<string, unknown>> {
    const body = await readJsonBody(req, limit);
    if (body === undefined) return {};
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new ConsoleError('invalid_input', 400);
    return body as Record<string, unknown>;
  }

  function bodyFailure(res: ServerResponse, err: BodyError): void {
    const code = err.status === 413 ? 'payload_too_large' : err.status === 415 ? 'unsupported_media_type' : 'bad_request';
    fail(res, err.status, code, { Connection: 'close' });
  }

  function limited(res: ServerResponse, group: string, key: string): boolean {
    const t = limiter.take(group, key);
    if (t.ok) return false;
    fail(res, 429, 'rate_limited', { 'Retry-After': t.retryAfterSeconds });
    return true;
  }

  // ---- POST /api/workspaces ------------------------------------------------------------------------------

  async function createWorkspace(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (limited(res, 'workspace', o.clientIp(req))) return;
    try {
      await readObject(req, CREATE_BODY_LIMIT);
    } catch (err) {
      if (err instanceof BodyError) return bodyFailure(res, err);
      if (err instanceof ConsoleError) return fail(res, 400, 'bad_request');
      throw err;
    }
    const created = await createHostedWorkspace({ store, keys, authority, cap: hosted.maxWorkspaces, now: () => new Date(now()) });
    if (created === undefined) return fail(res, 503, 'capacity');
    json(res, 201, { id: created.id, key: created.key });
  }

  // ---- /api/ws/* -----------------------------------------------------------------------------------------

  async function consoleApi(req: IncomingMessage, res: ServerResponse, path: string, note: RouteNote): Promise<void> {
    const method = req.method ?? 'GET';
    const sub = path.slice('/api/ws'.length);
    if (sub === '' || sub === '/') return fail(res, 404, 'not_found');
    const auth = await authenticate(req);
    if (!auth.ok) {
      note.route = '/api/ws/*';
      return fail(res, auth.status, auth.status === 401 ? 'unauthorized' : 'not_found', auth.status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {});
    }
    const id = auth.id;
    if (limited(res, 'wsapi', id)) return;
    await touch(id, auth.lastSeenMs);

    const data = store.scope(id);
    const makeBackend = () =>
      createHostedBackend({
        store,
        workspaceId: id,
        keys,
        authority,
        publicBaseUrl: baseUrl(req),
        ephemeral: !hosted.persistent,
        quotas: { servers: hosted.maxServers, tools: hosted.maxTools, invitations: hosted.maxInvitations },
        ...(runtime.demo === undefined ? {} : { demo: runtime.demo }),
        ...(runtime.resolver === undefined ? {} : { resolver: runtime.resolver }),
        events: gateways.events(id),
        approvals: createHostedApprovals({ workspaceId: id, data, store: gateways.approvals(id), now: () => new Date(now()) }).port,
        onChange: (wid) => gateways.invalidate(wid),
        now: () => new Date(now()),
      });

    try {
      if (sub === '/key/rotate') {
        note.route = '/api/ws/key/rotate';
        if (method !== 'POST') return fail(res, 405, 'method_not_allowed', { Allow: 'POST' });
        await readObject(req, CREATE_BODY_LIMIT);
        const next = rotateWorkspaceKey(id);
        await data.setKeyHash(hashWorkspaceKey(keys, next.secret));
        return json(res, 200, { key: next.key });
      }
      if (sub === '/demo') {
        note.route = '/api/ws/demo';
        if (method !== 'POST') return fail(res, 405, 'method_not_allowed', { Allow: 'POST' });
        const body = await readObject(req, CREATE_BODY_LIMIT);
        const alias = body['alias'];
        if (alias !== undefined && typeof alias !== 'string') throw new ConsoleError('invalid_input', 400);
        return json(res, 201, await makeBackend().addDemoServer(alias === '' ? undefined : alias));
      }
      if (sub === '/demo/changeling') {
        note.route = '/api/ws/demo/changeling';
        if (method !== 'PUT') return fail(res, 405, 'method_not_allowed', { Allow: 'PUT' });
        const body = await readObject(req, CREATE_BODY_LIMIT);
        if (typeof body['changed'] !== 'boolean') throw new ConsoleError('invalid_input', 400);
        if (runtime.demo === undefined) throw new ConsoleError('policy_denied', 403);
        await makeBackend().setDemoChanged(body['changed']);
        return json(res, 204);
      }

      const { match, allow } = matchRoute(consoleRoutes, method, `/api${sub}`);
      if (match === undefined) {
        note.route = '/api/ws/*';
        if (allow.length > 0) return fail(res, 405, 'method_not_allowed', { Allow: allow.join(', ') });
        return fail(res, 404, 'not_found');
      }
      note.route = `/api/ws${match.route.pattern.slice('/api'.length)}`;
      const isLive = match.route.pattern === '/api/live';
      if (isLive && (liveStreams.get(id) ?? 0) >= MAX_STREAMS_PER_WORKSPACE) return fail(res, 429, 'too_many_streams');
      const body = match.route.method === 'GET' ? undefined : await readJsonBody(req);
      if (isLive) {
        liveStreams.set(id, (liveStreams.get(id) ?? 0) + 1);
        res.on('close', () => {
          const n = (liveStreams.get(id) ?? 1) - 1;
          if (n <= 0) liveStreams.delete(id);
          else liveStreams.set(id, n);
        });
      }
      const result = await match.route.handler({
        backend: makeBackend(),
        params: match.params,
        query: new URL(req.url ?? '/', 'http://placeholder.invalid').searchParams,
        body,
        req,
        res,
      });
      if (result !== 'handled') json(res, result.status, result.body);
    } catch (err) {
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      if (err instanceof BodyError) return bodyFailure(res, err);
      const e = errorResult(err);
      json(res, e.status, e.body);
    }
  }

  // ---- POST /mcp/:id -------------------------------------------------------------------------------------

  async function mcp(req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    if (!ID_SHAPE.test(id)) return fail(res, 404, 'not_found');
    const rec = await store.find(id);
    if (rec === undefined) return fail(res, 404, 'not_found');
    if (limited(res, 'wsmcp', id)) return;
    let gateway;
    try {
      gateway = await gateways.get(id);
    } catch {
      return fail(res, 500, 'internal');
    }
    if (gateway === undefined) return fail(res, 404, 'not_found');
    await touch(id, rec.lastSeenMs);
    const handler = createMcpHandler({ gateway, allowed: allowedHostnames, maxBodyBytes: MCP_BODY_LIMIT, rateOk: () => true });
    await handler(req, res);
  }

  // ---- GET /events/:id -----------------------------------------------------------------------------------

  async function events(req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    if ((req.method ?? 'GET') !== 'GET') return fail(res, 405, 'method_not_allowed', { Allow: 'GET' });
    const token = bearer(req);
    const parsed = token === undefined ? undefined : parseWorkspaceKey(token);
    // A key for another workspace gets the same answer as a wrong key.
    if (parsed === undefined || parsed.id !== id) return fail(res, 401, 'unauthorized', { 'WWW-Authenticate': 'Bearer' });
    const auth = await authenticate(req);
    if (!auth.ok) return fail(res, auth.status, auth.status === 401 ? 'unauthorized' : 'not_found');
    if (limited(res, 'wsapi', id)) return;
    await touch(id, auth.lastSeenMs);
    const url = new URL(req.url ?? '/', 'http://placeholder.invalid');
    const sinceRaw = url.searchParams.get('since');
    let since: number | undefined;
    if (sinceRaw !== null) {
      since = Date.parse(sinceRaw);
      if (Number.isNaN(since)) return fail(res, 400, 'bad_request');
    }
    if ((eventStreams.get(id) ?? 0) >= MAX_STREAMS_PER_WORKSPACE || openEventStreams >= MAX_EVENT_STREAMS_GLOBAL) {
      return fail(res, 429, 'too_many_streams');
    }
    eventStreams.set(id, (eventStreams.get(id) ?? 0) + 1);
    openEventStreams++;
    const bus = gateways.events(id);
    let unsubscribe: (() => void) | undefined;
    let timer: NodeJS.Timeout | undefined;
    let closed = false;
    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      openEventStreams--;
      const n = (eventStreams.get(id) ?? 1) - 1;
      if (n <= 0) eventStreams.delete(id);
      else eventStreams.set(id, n);
      unsubscribe?.();
      if (timer !== undefined) clearInterval(timer);
    };
    const send = (chunk: string): void => {
      if (closed) return;
      res.write(chunk);
      // A client that does not read lets output pile up; drop it rather than grow without bound.
      if (res.writableLength > MAX_EVENT_BUFFER_BYTES) {
        cleanup();
        res.destroy();
      }
    };
    res.on('close', cleanup);
    res.on('error', cleanup);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    send(': connected\n\n');
    // History and subscription happen in one tick, so no event is missed or sent twice.
    if (since !== undefined) {
      for (const e of bus.history()) {
        const t = Date.parse(e.ts);
        if (!Number.isNaN(t) && t > since) send(sseLine(e));
      }
    }
    if (!closed) {
      unsubscribe = bus.subscribe((e) => send(sseLine(e)));
      timer = setInterval(() => send(': keep-alive\n\n'), o.keepAliveMs);
      timer.unref();
    }
  }

  // ---- dispatch, sweep -----------------------------------------------------------------------------------

  async function sweep(): Promise<number> {
    const removed = await store.expireIdle(now() - hosted.idleTtlMs);
    await gateways.sweep();
    return removed;
  }

  const sweepMs = o.sweepMs ?? 60_000;
  const sweepTimer =
    sweepMs > 0
      ? setInterval(() => {
          sweep().catch(() => undefined);
        }, sweepMs)
      : undefined;
  sweepTimer?.unref();

  return {
    async handle(req, res, path, note) {
      const method = req.method ?? 'GET';
      if (path === '/api/workspaces') {
        note.route = '/api/workspaces';
        if (method !== 'POST') fail(res, 405, 'method_not_allowed', { Allow: 'POST' });
        else await createWorkspace(req, res);
        return true;
      }
      if (path === '/api/ws' || path.startsWith('/api/ws/')) {
        note.route = '/api/ws/*';
        await consoleApi(req, res, path, note);
        return true;
      }
      const m = MCP_PATH.exec(path);
      if (m !== null) {
        note.route = '/mcp/:id';
        await mcp(req, res, m[1] as string);
        return true;
      }
      const e = EVENTS_PATH.exec(path);
      if (e !== null) {
        note.route = '/events/:id';
        await events(req, res, e[1] as string);
        return true;
      }
      return false;
    },
    sweep,
    async close() {
      if (sweepTimer !== undefined) clearInterval(sweepTimer);
      await gateways.close();
    },
  };
}
