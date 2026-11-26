// Console HTTP server: loopback only, no host option. Per request: guard (Host, Origin), rate limit,
// then for /api the body read and the session check, then the route. Static files skip body and session.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ConsoleBackend } from './backend.js';
import { checkHostAndOrigin } from './guard.js';
import { BodyError, readJsonBody, setSecurityHeaders } from './http.js';
import { createRoutes, errorResult, matchRoute } from './routes.js';
import { createSessionStore } from './session.js';
import type { SessionStore, SessionStoreOptions } from './session.js';
import { assetsBuilt, serveNotBuilt, serveStatic } from './static.js';

export const LOOPBACK = '127.0.0.1';

export interface ConsoleServerOptions {
  backend: ConsoleBackend;
  /** Built console-ui directory. When it is missing the API still works and `/` is a plain-text page. */
  assetsDir: string;
  /** 0 picks a free port. */
  port?: number;
  /** One line per request: method, route template, status, duration. Default writes to stderr. */
  log?: (line: string) => void;
  sessions?: SessionStoreOptions;
  /** Requests allowed per window across all clients. Default 600 per 60 s. */
  rateLimit?: { max: number; windowMs: number };
  heartbeatMs?: number;
  maxLiveStreams?: number;
  now?: () => number;
}

export interface ConsoleServer {
  readonly port: number;
  readonly secret: string;
  /** The one-time URL with the secret in the fragment. */
  readonly url: string;
  readonly sessions: SessionStore;
  close(): Promise<void>;
}

const KNOWN_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

function sendJson(res: ServerResponse, status: number, body?: unknown, extra: Record<string, string> = {}): void {
  if (status === 204 || body === undefined) {
    res.writeHead(status, extra);
    res.end();
    return;
  }
  const text = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': text.length, ...extra });
  res.end(text);
}

function bearer(req: IncomingMessage): string | undefined {
  const h = req.headers.authorization;
  if (typeof h !== 'string') return undefined;
  const m = /^Bearer (\S+)$/.exec(h);
  return m?.[1];
}

export async function startConsoleServer(options: ConsoleServerOptions): Promise<ConsoleServer> {
  const sessions = createSessionStore({ ...options.sessions, ...(options.now ? { now: options.now } : {}) });
  const routes = createRoutes({
    sessions,
    ...(options.heartbeatMs === undefined ? {} : { heartbeatMs: options.heartbeatMs }),
    ...(options.maxLiveStreams === undefined ? {} : { maxLiveStreams: options.maxLiveStreams }),
  });
  const log = options.log ?? ((line: string) => void process.stderr.write(line + '\n'));
  const now = options.now ?? Date.now;
  const limit = options.rateLimit ?? { max: 600, windowMs: 60_000 };
  let windowStart = now();
  let windowCount = 0;
  const built = await assetsBuilt(options.assetsDir);
  let boundPort = 0;

  function limited(): boolean {
    const t = now();
    if (t - windowStart >= limit.windowMs) {
      windowStart = t;
      windowCount = 0;
    }
    windowCount++;
    return windowCount > limit.max;
  }

  async function handle(req: IncomingMessage, res: ServerResponse, setPattern: (p: string) => void): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'http://placeholder.invalid');
    const rawPath = (req.url ?? '/').split('?')[0] ?? '/';
    const isApi = rawPath === '/api' || rawPath.startsWith('/api/');
    setSecurityHeaders(res, { api: isApi });

    const guard = checkHostAndOrigin(req.headers, boundPort);
    if (!guard.ok) return sendJson(res, 403, { error: 'forbidden' });
    if (limited()) return sendJson(res, 429, { error: 'rate_limited' }, { 'Retry-After': '60' });

    if (!isApi) {
      setPattern('static');
      if (method !== 'GET' && method !== 'HEAD') return sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, HEAD' });
      const head = method === 'HEAD';
      if (!built) {
        if (rawPath === '/') return serveNotBuilt(head, res);
        return sendJson(res, 404, { error: 'not_found' });
      }
      if (!(await serveStatic(options.assetsDir, rawPath, head, res))) sendJson(res, 404, { error: 'not_found' });
      return;
    }

    const { match, allow } = matchRoute(routes, method, rawPath);
    if (match) setPattern(match.route.pattern);
    else setPattern('/api/*');

    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      if (err instanceof BodyError) {
        const error = err.status === 413 ? 'payload_too_large' : err.status === 415 ? 'unsupported_media_type' : 'bad_request';
        return sendJson(res, err.status, { error }, { Connection: 'close' });
      }
      throw err;
    }

    if (!match?.route.public) {
      const token = bearer(req);
      if (token === undefined || !sessions.verify(token)) return sendJson(res, 401, { error: 'unauthorized' });
    }
    if (!match) {
      if (allow.length > 0) return sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: allow.join(', ') });
      return sendJson(res, 404, { error: 'not_found' });
    }

    try {
      const result = await match.route.handler({
        backend: options.backend,
        params: match.params,
        query: url.searchParams,
        body,
        req,
        res,
      });
      if (result !== 'handled') sendJson(res, result.status, result.body);
    } catch (err) {
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      const e = errorResult(err);
      sendJson(res, e.status, e.body);
    }
  }

  const server: Server = createServer((req, res) => {
    const started = now();
    const rawMethod = (req.method ?? 'GET').toUpperCase();
    const method = KNOWN_METHODS.has(rawMethod) ? rawMethod : 'OTHER';
    let pattern = '-';
    let logged = false;
    // 'close' fires when the response finishes or the connection drops, so streams are logged at their end.
    res.on('close', () => {
      if (logged) return;
      logged = true;
      // Route template and status only: never the raw path, query, headers, or body.
      log(`${method} ${pattern} ${res.statusCode} ${Math.max(0, now() - started)}ms`);
    });
    handle(req, res, (p) => {
      pattern = p;
    }).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: 'internal' });
      else if (!res.writableEnded) res.end();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, LOOPBACK, () => {
      server.off('error', reject);
      resolve();
    });
  });
  boundPort = (server.address() as AddressInfo).port;

  return {
    port: boundPort,
    secret: sessions.secret,
    url: `http://${LOOPBACK}:${boundPort}/#secret=${sessions.secret}`,
    sessions,
    close() {
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
