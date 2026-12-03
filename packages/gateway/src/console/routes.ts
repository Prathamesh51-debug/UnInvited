// Route table for the console API. One array drives routing and the tests. Only POST /api/session is public.
import type { ServerResponse } from 'node:http';
import { parseApprovalSettings } from '../approval/rules.js';
import type {
  ApprovalDecision,
  ApprovalSettings,
  AuditKind,
  AuditQuery,
  CreateWebhook,
  ErrorCode,
  LiveEvent,
  WebhookEventType,
  WebhookFormat,
} from './types.js';
import { APPROVAL_ROUTES, ConsoleError } from './types.js';
import type { RouteContext, RouteDef, RouteResult } from './http.js';
import { MAX_LIVE_STREAMS } from './http.js';
import { writeSseFrame } from '../sse-write.js';
import type { SessionStore } from './session.js';

/** The one place ConsoleError codes become HTTP statuses. Codes not listed are 400. */
const STATUS_BY_CODE: Readonly<Partial<Record<ErrorCode, number>>> = {
  not_found: 404,
  conflict: 409,
  changed_since_viewed: 409,
  identity_not_approved: 409,
  risk_not_accepted: 409,
  policy_denied: 403,
  upstream_unreachable: 502,
  config_invalid: 500,
  key_unavailable: 500,
  registry_unreadable: 500,
  usage_unreadable: 500,
  too_many: 429,
};

export function statusForCode(code: ErrorCode): number {
  return STATUS_BY_CODE[code] ?? 400;
}

/** Turns anything a handler threw into `{status, body}`. Only a ConsoleError's closed code is sent. */
export function errorResult(err: unknown): { status: number; body: { error: string } } {
  if (err instanceof ConsoleError) return { status: statusForCode(err.code), body: { error: err.code } };
  return { status: 500, body: { error: 'internal' } };
}

function bad(): ConsoleError {
  return new ConsoleError('invalid_input', 400);
}

function obj(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw bad();
  return body as Record<string, unknown>;
}

function str(o: Record<string, unknown>, key: string): string {
  const v = o[key];
  if (typeof v !== 'string' || v === '') throw bad();
  return v;
}

/** Five fields only, whatever the source object carries. */
export function pickLiveEvent(e: LiveEvent): LiveEvent {
  const out: LiveEvent = { kind: e.kind, ts: e.ts };
  if (e.alias !== undefined) out.alias = e.alias;
  if (e.tool !== undefined) out.tool = e.tool;
  if (e.reason !== undefined) out.reason = e.reason;
  return out;
}

const AUDIT_KINDS: readonly string[] = ['list', 'call', 'method', 'identity', 'refresh', 'approval'];

/** A decision body is exactly `{decision: 'allow' | 'deny'}`. */
function decisionBody(body: unknown): ApprovalDecision {
  const o = obj(body);
  if (Object.keys(o).length !== 1) throw bad();
  const d = o['decision'];
  if (d !== 'allow' && d !== 'deny') throw bad();
  return d;
}

/** Rule settings go through the shared parser; any defect is `invalid_input`. */
function settingsBody(body: unknown): ApprovalSettings {
  const r = parseApprovalSettings(obj(body));
  if (!r.ok) throw bad();
  return r.settings;
}

const WEBHOOK_FORMATS: readonly string[] = ['generic', 'slack', 'discord'];
const WEBHOOK_TYPES: readonly string[] = ['tool_changed', 'tool_quarantined', 'call_denied', 'identity_changed'];

/** A create body is exactly `{url, format, subscribedTypes}`; unknown keys and bad values are `invalid_input`. */
function webhookBody(body: unknown): CreateWebhook {
  const o = obj(body);
  const keys = Object.keys(o);
  if (keys.length !== 3 || !keys.every((k) => k === 'url' || k === 'format' || k === 'subscribedTypes')) throw bad();
  const url = str(o, 'url');
  const format = o['format'];
  if (typeof format !== 'string' || !WEBHOOK_FORMATS.includes(format)) throw bad();
  const types = o['subscribedTypes'];
  if (!Array.isArray(types) || types.length === 0 || types.length > WEBHOOK_TYPES.length) throw bad();
  for (const t of types) if (typeof t !== 'string' || !WEBHOOK_TYPES.includes(t)) throw bad();
  if (new Set(types).size !== types.length) throw bad();
  return { url, format: format as WebhookFormat, subscribedTypes: types as WebhookEventType[] };
}

function auditQuery(q: URLSearchParams): AuditQuery {
  const out: AuditQuery = {};
  const kind = q.get('kind');
  if (kind !== null) {
    if (!AUDIT_KINDS.includes(kind)) throw bad();
    out.kind = kind as AuditKind;
  }
  const tool = q.get('tool');
  if (tool !== null) out.tool = tool;
  const server = q.get('server');
  if (server !== null) out.server = server;
  const limit = q.get('limit');
  if (limit !== null) {
    if (!/^[1-9][0-9]{0,4}$/.test(limit)) throw bad();
    out.limit = Number(limit);
  }
  return out;
}

export interface RouteDeps {
  sessions: SessionStore;
  /** Heartbeat comment interval for live streams. */
  heartbeatMs?: number;
  maxLiveStreams?: number;
}

const json = (body: unknown, status = 200): RouteResult => ({ status, body });

export function createRoutes(deps: RouteDeps): RouteDef[] {
  const heartbeatMs = deps.heartbeatMs ?? 15_000;
  const maxStreams = deps.maxLiveStreams ?? MAX_LIVE_STREAMS;
  let openStreams = 0;

  async function live(ctx: RouteContext): Promise<RouteResult> {
    if (openStreams >= maxStreams) return json({ error: 'too_many_streams' }, 429);
    openStreams++;
    const res: ServerResponse = ctx.res;
    let closed = false;
    let unsubscribe: (() => void) | undefined;
    const timer = setInterval(() => {
      write(': keep-alive\n\n');
    }, heartbeatMs);
    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      openStreams--;
      clearInterval(timer);
      unsubscribe?.();
      unsubscribe = undefined;
      if (!res.writableEnded && !res.destroyed) res.end();
    };
    const write = (frame: string): void => {
      if (!closed && !writeSseFrame(res, frame)) cleanup();
    };
    res.on('close', cleanup);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    write(': connected\n\n');
    if (closed) return 'handled';
    try {
      const unsub = await ctx.backend.live.subscribe((e) => {
        write(`event: live\ndata: ${JSON.stringify(pickLiveEvent(e))}\n\n`);
      });
      if (closed) unsub();
      else unsubscribe = unsub;
    } catch (err) {
      // Headers are already sent; report the closed code as a stream event and end.
      write(`event: error\ndata: ${JSON.stringify(errorResult(err).body)}\n\n`);
      cleanup();
    }
    return 'handled';
  }

  return [
    {
      method: 'POST',
      pattern: '/api/session',
      public: true,
      async handler(ctx) {
        const body = ctx.body === undefined ? {} : obj(ctx.body);
        const r = deps.sessions.exchange(body['secret']);
        if (r.status === 'ok') return json({ session: r.session });
        return json({ error: r.status === 'locked' ? 'locked' : 'unauthorized' }, r.status === 'locked' ? 429 : 401);
      },
    },
    { method: 'GET', pattern: '/api/info', handler: async (c) => json(await c.backend.info()) },
    { method: 'GET', pattern: '/api/servers', handler: async (c) => json(await c.backend.listServers()) },
    {
      method: 'POST',
      pattern: '/api/servers',
      handler: async (c) => json(await c.backend.addHttpServer(obj(c.body) as never), 201),
    },
    {
      method: 'POST',
      pattern: '/api/servers/stdio/propose',
      handler: async (c) => json(await c.backend.proposeStdioServer(obj(c.body) as never)),
    },
    {
      method: 'POST',
      pattern: '/api/servers/stdio/confirm',
      async handler(c) {
        const b = obj(c.body);
        return json(await c.backend.confirmStdioServer(str(b, 'proposalId'), str(b, 'commandLine')));
      },
    },
    {
      method: 'DELETE',
      pattern: '/api/servers/:alias',
      async handler(c) {
        await c.backend.removeServer(c.params['alias'] as string);
        return { status: 204 };
      },
    },
    {
      method: 'POST',
      pattern: '/api/servers/:alias/refresh',
      handler: async (c) => json(await c.backend.refreshServer(c.params['alias'] as string)),
    },
    {
      method: 'GET',
      pattern: '/api/servers/:alias/tools',
      handler: async (c) => json(await c.backend.listTools(c.params['alias'] as string)),
    },
    {
      method: 'GET',
      pattern: '/api/servers/:alias/resources',
      handler: async (c) => json(await c.backend.listResourceMappings(c.params['alias'] as string)),
    },
    {
      method: 'PUT',
      pattern: '/api/servers/:alias/resources/:tool',
      async handler(c) {
        const arg = str(obj(c.body), 'arg');
        return json(await c.backend.setResourceMapping(c.params['alias'] as string, c.params['tool'] as string, arg));
      },
    },
    {
      method: 'DELETE',
      pattern: '/api/servers/:alias/resources/:tool',
      async handler(c) {
        await c.backend.removeResourceMapping(c.params['alias'] as string, c.params['tool'] as string);
        return { status: 204 };
      },
    },
    {
      method: 'POST',
      pattern: '/api/servers/:alias/identity/approve',
      async handler(c) {
        await c.backend.approveIdentity(c.params['alias'] as string, str(obj(c.body), 'expectedId'));
        return { status: 204 };
      },
    },
    {
      method: 'POST',
      pattern: '/api/servers/:alias/tools/:tool/approve',
      async handler(c) {
        const o = obj(c.body);
        // Strict body: only these two keys, and acceptRisk must be a boolean when present.
        if (!Object.keys(o).every((k) => k === 'expectedFingerprint' || k === 'acceptRisk')) throw bad();
        const fp = str(o, 'expectedFingerprint');
        const accept = o['acceptRisk'];
        if (accept !== undefined && typeof accept !== 'boolean') throw bad();
        const params = [c.params['alias'] as string, c.params['tool'] as string, fp] as const;
        return json(await (accept === true ? c.backend.approveTool(...params, true) : c.backend.approveTool(...params)));
      },
    },
    { method: 'GET', pattern: '/api/invitations', handler: async (c) => json(await c.backend.listInvitations()) },
    {
      method: 'POST',
      pattern: '/api/invitations',
      handler: async (c) => json(await c.backend.createInvitation(obj(c.body) as never), 201),
    },
    {
      method: 'POST',
      pattern: '/api/invitations/:id/narrow',
      // The path id wins over any parentId in the body.
      handler: async (c) =>
        json(await c.backend.narrowInvitation({ ...obj(c.body), parentId: c.params['id'] as string } as never), 201),
    },
    {
      method: 'POST',
      pattern: '/api/invitations/:id/revoke',
      handler: async (c) => json(await c.backend.revokeInvitation(c.params['id'] as string)),
    },
    { method: 'GET', pattern: '/api/webhooks', handler: async (c) => json(await c.backend.listWebhooks()) },
    {
      method: 'POST',
      pattern: '/api/webhooks',
      // The only response that carries a webhook secret.
      handler: async (c) => json(await c.backend.createWebhook(webhookBody(c.body)), 201),
    },
    {
      method: 'DELETE',
      pattern: '/api/webhooks/:id',
      async handler(c) {
        await c.backend.removeWebhook(c.params['id'] as string);
        return { status: 204 };
      },
    },
    { method: 'GET', pattern: '/api/connect', handler: async (c) => json(await c.backend.connectEntries()) },
    { method: 'GET', pattern: '/api/usage', handler: async (c) => json(await c.backend.usage()) },
    { method: 'GET', pattern: '/api/audit', handler: async (c) => json(await c.backend.auditHistory(auditQuery(c.query))) },
    { method: APPROVAL_ROUTES.list.method, pattern: APPROVAL_ROUTES.list.path, handler: async (c) => json(await c.backend.approvals.list()) },
    {
      method: APPROVAL_ROUTES.getRules.method,
      pattern: APPROVAL_ROUTES.getRules.path,
      handler: async (c) => json(await c.backend.approvals.getSettings()),
    },
    {
      method: APPROVAL_ROUTES.setRules.method,
      pattern: APPROVAL_ROUTES.setRules.path,
      handler: async (c) => json(await c.backend.approvals.setSettings(settingsBody(c.body))),
    },
    {
      method: APPROVAL_ROUTES.decide.method,
      pattern: APPROVAL_ROUTES.decide.path,
      handler: async (c) => json(await c.backend.approvals.decide(c.params['id'] as string, decisionBody(c.body))),
    },
    { method: 'GET', pattern: '/api/live', handler: live },
    { method: 'GET', pattern: '/api/live/source', handler: async (c) => json(await c.backend.live.status()) },
    {
      method: 'POST',
      pattern: '/api/live/source',
      async handler(c) {
        const b = obj(c.body);
        const session = b['session'];
        if (session !== undefined && typeof session !== 'string') throw bad();
        return json(await c.backend.live.configure(str(b, 'url'), session));
      },
    },
    { method: 'DELETE', pattern: '/api/live/source', handler: async (c) => json(await c.backend.live.disconnect()) },
  ];
}

export interface RouteMatch {
  route: RouteDef;
  params: Record<string, string>;
}

/** Matches one path against the table. Literal segments beat `:param` segments. `allow` lists methods for a 405. */
export function matchRoute(
  routes: readonly RouteDef[],
  method: string,
  path: string,
): { match?: RouteMatch; allow: string[] } {
  const parts = path.split('/');
  const allow: string[] = [];
  let best: RouteMatch | undefined;
  let bestLiterals = -1;
  for (const route of routes) {
    const pat = route.pattern.split('/');
    if (pat.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let literals = 0;
    let ok = true;
    for (let i = 0; i < pat.length; i++) {
      const p = pat[i] as string;
      const seg = parts[i] as string;
      if (p.startsWith(':')) {
        if (seg === '') {
          ok = false;
          break;
        }
        try {
          params[p.slice(1)] = decodeURIComponent(seg);
        } catch {
          ok = false;
          break;
        }
      } else if (p === seg) literals++;
      else {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    if (!allow.includes(route.method)) allow.push(route.method);
    if (route.method === method && literals > bestLiterals) {
      best = { route, params };
      bestLiterals = literals;
    }
  }
  return best === undefined ? { allow } : { match: best, allow };
}
