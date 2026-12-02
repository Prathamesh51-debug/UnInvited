// HTTP front end for the gateway: POST /mcp over Streamable HTTP (stateless, one transport per request).
// Order per request: Host/Origin check (invariant 8), per-IP rate limit, path dispatch, then the proxy.
// The invitation is read from `Authorization: Bearer` and handed to the authority check through
// AsyncLocalStorage; it never reaches a log line or an error body. The session an invitation binds to is
// chosen by the gateway process (AuthorityDeps.session), not by the request or the transport's mcp-session-id.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer } from 'node:http';
import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import {
  WebStandardStreamableHTTPServerTransport,
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  originValidationResponse,
} from '@modelcontextprotocol/server';
import type { GatewayEvent, GatewayEvents } from './events.js';
import type { Gateway } from './proxy.js';

/**
 * Options for `createMcpHandler`. All security checks (Host/Origin, rate limit, body limit,
 * token extraction) are configured here so the handler is reusable across different server
 * environments (standalone `startHttpServe` or the hosted `/mcp/:workspaceId` route).
 */
export interface McpHandlerOptions {
  gateway: Gateway;
  /** Pre-built list of allowed hostnames (no ports; IPv6 with brackets). */
  allowed: readonly string[];
  /** Max request body bytes. Default 4 MiB. */
  maxBodyBytes?: number;
  /**
   * Called with the requesting IP; return false to send 429. The caller owns the rate-limiter
   * state; `createMcpHandler` calls this once per POST and trusts the result.
   */
  rateOk: (ip: string) => boolean;
  /** Maps the Authorization header value to the invitation text. Default: bearerFromHeader. */
  getToken?: (authorizationHeader: string | undefined) => string | undefined;
}

export interface HttpServeOptions {
  gateway: Gateway;
  port: number;
  /** Default 127.0.0.1. A non-loopback host needs a non-empty allowedHosts. */
  host?: string;
  /** Hostnames (no ports; IPv6 with brackets) accepted in Host and Origin. */
  allowedHosts?: readonly string[];
  /** Maps the Authorization header to the invitation text. Default: the value of a `Bearer` header. */
  getToken?: (authorizationHeader: string | undefined) => string | undefined;
  maxBodyBytes?: number;
  rateLimit?: { windowMs: number; max: number };
  /** Event bus served at GET /events. Without it /events is 404. */
  events?: GatewayEvents;
  /**
   * Decides whether a bearer invitation may read /events (see createEventsAuthorizer). Without it
   * every /events request is denied.
   */
  authorizeEvents?: (token: string) => boolean | Promise<boolean>;
  /** Concurrent /events streams allowed. Default 16. */
  maxEventClients?: number;
  /** A stream whose unsent output exceeds this many bytes is disconnected. Default 256 KiB. */
  maxEventBufferBytes?: number;
  /** Interval of the : keep-alive comment. Default 15 s. */
  heartbeatMs?: number;
}

export interface HttpServeHandle {
  close(): Promise<void>;
  readonly port: number;
  /** Open /events streams right now. */
  readonly eventClients: number;
}

const DEFAULT_MAX_BODY = 4 * 1024 * 1024;
const DEFAULT_RATE = { windowMs: 10_000, max: 100 };
const DEFAULT_MAX_EVENT_CLIENTS = 16;
const DEFAULT_MAX_EVENT_BUFFER = 256 * 1024;
const DEFAULT_HEARTBEAT_MS = 15_000;
const MAX_TRACKED_IPS = 10_000;
const LOOPBACK = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

/** True for the hosts that may bind without ALLOWED_HOSTS. */
export function isLoopbackHost(host: string): boolean {
  return LOOPBACK.has(host.toLowerCase());
}

const requestContext = new AsyncLocalStorage<{ token: string | undefined }>();

/** The invitation of the HTTP request being processed. Pass this as `getToken` to createAuthorityCheck. */
export function currentBearerToken(): string | undefined {
  return requestContext.getStore()?.token;
}

export function bearerFromHeader(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const m = /^Bearer[ ]+([^\s]+)$/i.exec(header.trim());
  return m?.[1];
}

function plain(status: number, text: string, headers: Record<string, string> = {}): Response {
  return new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8', ...headers } });
}

function createRateLimiter(cfg: { windowMs: number; max: number }, now: () => number): (ip: string) => boolean {
  let windowStart = now();
  let counts = new Map<string, number>();
  return (ip) => {
    const t = now();
    if (t - windowStart >= cfg.windowMs) {
      windowStart = t;
      counts = new Map();
    }
    const n = (counts.get(ip) ?? 0) + 1;
    if (n === 1 && counts.size >= MAX_TRACKED_IPS) return false;
    counts.set(ip, n);
    return n <= cfg.max;
  };
}

/** Only the five secret-free fields of an event ever reach the wire. */
function eventLine(e: GatewayEvent): string {
  const o: Record<string, string> = { kind: e.kind, ts: e.ts };
  if (e.alias !== undefined) o['alias'] = e.alias;
  if (e.tool !== undefined) o['tool'] = e.tool;
  if (e.reason !== undefined) o['reason'] = e.reason;
  return `data: ${JSON.stringify(o)}

`;
}

function toWebRequest(req: IncomingMessage, url: URL): Request {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) for (const x of v) headers.append(k, x);
    else headers.set(k, v);
  }
  const method = req.method ?? 'GET';
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const init: RequestInit & { duplex?: 'half' } = { method, headers };
  if (hasBody) {
    init.body = Readable.toWeb(req) as unknown as ReadableStream;
    init.duplex = 'half';
  }
  return new Request(url, init);
}

async function writeWebResponse(res: ServerResponse, r: Response): Promise<void> {
  const headers: Record<string, string> = {};
  r.headers.forEach((v, k) => {
    headers[k] = v;
  });
  res.writeHead(r.status, headers);
  if (r.body === null) {
    res.end();
    return;
  }
  const reader = r.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(value)) await new Promise<void>((resolve) => res.once('drain', resolve));
    }
  } finally {
    res.end();
  }
}

/**
 * Returns a node:http-compatible handler for a single stateless `POST /mcp` request.
 *
 * The handler runs these checks in order (matching security invariant 8):
 *   1. Host/Origin validation against `opts.allowed`
 *   2. Per-IP rate limit via `opts.rateOk`
 *   3. Method must be POST (405 otherwise)
 *   4. Bearer token extraction → `requestContext` (AsyncLocalStorage)
 *   5. Stateless Streamable-HTTP transport creation + gateway.connect + handleRequest
 *
 * `startHttpServe` calls this for `/mcp`; the hosted server calls it for `/mcp/:workspaceId`
 * with a per-workspace gateway and deps.
 */
export function createMcpHandler(opts: McpHandlerOptions): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const maxBody = opts.maxBodyBytes ?? DEFAULT_MAX_BODY;
  const tokenOf = opts.getToken ?? bearerFromHeader;

  async function handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://gateway.invalid');
    } catch {
      await writeWebResponse(res, plain(400, 'bad request'));
      return;
    }
    let webReq: Request;
    try {
      webReq = toWebRequest(req, url);
    } catch {
      await writeWebResponse(res, plain(400, 'bad request'));
      return;
    }
    const badHost = hostHeaderValidationResponse(webReq, [...opts.allowed]);
    if (badHost !== undefined) {
      await writeWebResponse(res, badHost);
      return;
    }
    const badOrigin = originValidationResponse(webReq, [...opts.allowed]);
    if (badOrigin !== undefined) {
      await writeWebResponse(res, badOrigin);
      return;
    }
    if (!opts.rateOk(req.socket.remoteAddress ?? 'unknown')) {
      await writeWebResponse(res, plain(429, 'too many requests', { 'retry-after': '10' }));
      return;
    }
    // Stateless: no server-initiated stream and no transport session to delete.
    if (webReq.method !== 'POST') {
      await writeWebResponse(res, plain(405, 'method not allowed', { allow: 'POST' }));
      return;
    }
    const token = tokenOf(req.headers['authorization']);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: maxBody,
    });
    try {
      const r = await requestContext.run({ token }, async () => {
        await opts.gateway.connect(transport);
        return transport.handleRequest(webReq);
      });
      await writeWebResponse(res, r);
    } catch {
      await writeWebResponse(res, plain(500, 'internal error'));
    } finally {
      await transport.close().catch(() => {});
    }
  }

  return handleMcp;
}

export async function startHttpServe(opts: HttpServeOptions): Promise<HttpServeHandle> {
  const host = opts.host ?? '127.0.0.1';
  const loopback = isLoopbackHost(host);
  const configured = [...(opts.allowedHosts ?? [])].filter((h) => h !== '');
  if (!loopback && configured.length === 0) {
    throw new Error('ALLOWED_HOSTS is required to bind a non-loopback host');
  }
  const allowed = configured.length > 0 ? configured : localhostAllowedHostnames();
  const maxBody = opts.maxBodyBytes ?? DEFAULT_MAX_BODY;
  const tokenOf = opts.getToken ?? bearerFromHeader;
  const rateOk = createRateLimiter(opts.rateLimit ?? DEFAULT_RATE, Date.now);

  const maxEventClients = opts.maxEventClients ?? DEFAULT_MAX_EVENT_CLIENTS;
  const maxEventBuffer = opts.maxEventBufferBytes ?? DEFAULT_MAX_EVENT_BUFFER;
  const heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  let eventClients = 0;

  // Build the /mcp handler once, reuse for every request on that path.
  // Taint is shared across clients: one `serve --http` process has one gateway and one taint tracker,
  // so a source call by any client taints the sinks for every client of that process.
  const mcpHandler = createMcpHandler({ gateway: opts.gateway, allowed, maxBodyBytes: maxBody, rateOk, getToken: tokenOf });

  /** Streams events to one client. Returns a Response only when it refuses; undefined once it owns es. */
  async function serveEvents(req: IncomingMessage, res: ServerResponse, url: URL): Promise<Response | undefined> {
    const events = opts.events;
    if (events === undefined) return plain(404, 'not found');
    const token = tokenOf(req.headers['authorization']);
    let ok = false;
    if (token !== undefined && opts.authorizeEvents !== undefined) {
      try {
        ok = (await opts.authorizeEvents(token)) === true;
      } catch {
        ok = false;
      }
    }
    if (!ok) return plain(401, 'unauthorized', { 'www-authenticate': 'Bearer' });
    const sinceRaw = url.searchParams.get('since');
    let since: number | undefined;
    if (sinceRaw !== null) {
      since = Date.parse(sinceRaw);
      if (Number.isNaN(since)) return plain(400, 'bad request');
    }
    if (eventClients >= maxEventClients) return plain(503, 'too many event streams', { 'retry-after': '5' });

    eventClients++;
    let unsubscribe: (() => void) | undefined;
    let timer: NodeJS.Timeout | undefined;
    let closed = false;
    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      eventClients--;
      unsubscribe?.();
      if (timer !== undefined) clearInterval(timer);
    };
    const send = (chunk: string): void => {
      if (closed) return;
      res.write(chunk);
      // A client that does not read lets output pile up here; drop it rather than grow without bound.
      if (res.writableLength > maxEventBuffer) {
        cleanup();
        res.destroy();
      }
    };
    res.on('close', cleanup);
    res.on('error', cleanup);
    req.on('error', cleanup);

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    send(': connected\n\n');
    // History and subscription happen in one tick, so no event is missed or sent twice.
    if (since !== undefined) {
      for (const e of events.history()) {
        const t = Date.parse(e.ts);
        if (!Number.isNaN(t) && t > since) send(eventLine(e));
      }
    }
    if (!closed) {
      unsubscribe = events.subscribe((e) => send(eventLine(e)));
      timer = setInterval(() => send(': keep-alive\n\n'), heartbeatMs);
      timer.unref();
    }
    return undefined;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://gateway.invalid');
    } catch {
      await writeWebResponse(res, plain(400, 'bad request'));
      return;
    }
    let webReq: Request;
    try {
      webReq = toWebRequest(req, url);
    } catch {
      await writeWebResponse(res, plain(400, 'bad request'));
      return;
    }
    // /mcp runs the whole check chain (Host, Origin, rate limit, method) inside the extracted handler.
    if (url.pathname === '/mcp') {
      await mcpHandler(req, res);
      return;
    }
    const badHost = hostHeaderValidationResponse(webReq, allowed);
    if (badHost !== undefined) {
      await writeWebResponse(res, badHost);
      return;
    }
    const badOrigin = originValidationResponse(webReq, allowed);
    if (badOrigin !== undefined) {
      await writeWebResponse(res, badOrigin);
      return;
    }
    if (!rateOk(req.socket.remoteAddress ?? 'unknown')) {
      await writeWebResponse(res, plain(429, 'too many requests', { 'retry-after': '10' }));
      return;
    }
    if (url.pathname === '/events') {
      if (webReq.method !== 'GET') {
        await writeWebResponse(res, plain(405, 'method not allowed', { allow: 'GET' }));
        return;
      }
      const evResp = await serveEvents(req, res, url);
      if (evResp !== undefined) await writeWebResponse(res, evResp);
      return;
    }
    await writeWebResponse(res, plain(404, 'not found'));
  }
  const server: HttpServer = createServer((req, res) => {
    handle(req, res)
      .catch(() => writeWebResponse(res, plain(500, 'internal error')))
      .catch(() => {
        res.destroy();
      });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const port = (server.address() as AddressInfo).port;

  return {
    port,
    get eventClients() {
      return eventClients;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
