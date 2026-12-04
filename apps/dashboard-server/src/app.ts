import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { BODY_LIMIT, BodyTooLargeError, readBody } from './body.js';
import type { ServerConfig } from './config.js';
import { setSecurityHeaders } from './headers.js';
import { hostAllowed, originAllowed } from './hosts.js';
import { formatLog, shortId, stdoutSink } from './log.js';
import type { LogSink } from './log.js';
import { createHostedRoutes, hostedRateGroups } from './hosted/routes.js';
import type { HostedRoutes, HostedRuntime } from './hosted/routes.js';
import { createRateLimiter, DEFAULT_GROUPS } from './rate-limit.js';
import type { RateLimiter } from './rate-limit.js';
import type { Registry, RunResult } from './registry.js';
import { createRouter } from './router.js';
import { openSse } from './sse.js';
import { serveStatic } from './static.js';
import { renderTrackerPage, renderTrackerRss, MAX_PAGE_ROWS_PER_SERVER, MAX_RSS_ITEMS, TRACKER_CSS, TRACKER_CSS_PATH } from './tracker/routes.js';
import type { TrackerHistoryRow, TrackerHistoryStore } from '@uninvited/gateway/hosted';

export const MAX_ACTIVE_RUNS = 4;
export const MAX_EVENT_STREAMS = 5;
const TRACKER_CSS_ROUTE = TRACKER_CSS_PATH;
const SCENARIO_NAME = /^[a-z-]{1,40}$/;

export interface AppOptions {
  config: ServerConfig;
  registry: Registry;
  /** The allow-list of scenario names with titles. */
  scenarios: readonly { name: string; title: string }[];
  now?: () => number;
  log?: LogSink;
  keepAliveMs?: number;
  rateLimiter?: RateLimiter;
  maxActiveRuns?: number;
  /** Store, authority and demo for hosted mode. Required when config.hosted is set. */
  hosted?: HostedRuntime;
  /** Hosted idle-sweep period in ms; 0 disables the timer. Default 60 s. */
  hostedSweepMs?: number;
  /**
   * Tracker data, present only when the tracker is enabled (main.ts opens the store only then).
   * Absent: /tracker, /tracker.rss and /tracker.css still answer, with the disabled empty state.
   */
  tracker?: { servers: readonly { alias: string }[]; store: TrackerHistoryStore };
}

export interface App {
  server: Server;
  /** The hosted routes, when hosted mode is on (tests call sweep()). */
  hosted: HostedRoutes | undefined;
  /** Ends open event streams and closes the HTTP server. */
  close(): Promise<void>;
}

type Handler = (ctx: Ctx) => Promise<void> | void;
interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  params: Record<string, string>;
  ip: string;
}

export function createApp(opts: AppOptions): App {
  const { config, registry } = opts;
  const now = opts.now ?? Date.now;
  const sink = opts.log ?? stdoutSink;
  const keepAliveMs = opts.keepAliveMs ?? 15_000;
  const maxRuns = opts.maxActiveRuns ?? MAX_ACTIVE_RUNS;
  if (config.hosted !== undefined && opts.hosted === undefined) throw new Error('hosted mode needs opts.hosted');
  const limiter =
    opts.rateLimiter ??
    createRateLimiter({
      now,
      ...(config.hosted === undefined ? {} : { groups: { ...DEFAULT_GROUPS, ...hostedRateGroups(config.hosted) } }),
    });
  const scenarioNames = new Set(opts.scenarios.map((s) => s.name));
  const streams = new Map<string, number>();
  const stoppers = new Set<() => void>();
  let activeRuns = 0;

  const sendJson = (res: ServerResponse, status: number, body: unknown): void => {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
      ...(res.req?.url?.startsWith('/api/') ? { 'Cache-Control': 'no-store' } : {}),
    });
    res.end(text);
  };
  const fail = (res: ServerResponse, status: number, code: string, extra: Record<string, string | number> = {}): void => {
    for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
    sendJson(res, status, { error: code });
  };

  const clientIp = (req: IncomingMessage): string => {
    if (config.clientIpHeader !== undefined) {
      const raw = req.headers[config.clientIpHeader];
      const v = (Array.isArray(raw) ? raw[0] : raw)?.split(',')[0]?.trim();
      if (v) return v;
    }
    return req.socket.remoteAddress ?? 'unknown';
  };
  const hosted: HostedRoutes | undefined =
    config.hosted !== undefined && opts.hosted !== undefined
      ? createHostedRoutes({
          hosted: config.hosted,
          allowedHosts: config.allowedHosts,
          runtime: opts.hosted,
          limiter,
          now,
          clientIp,
          keepAliveMs,
          ...(opts.hostedSweepMs === undefined ? {} : { sweepMs: opts.hostedSweepMs }),
        })
      : undefined;

  const routes: { method: string; pattern: string; value: { handler: Handler; limited?: 'create' | 'run' } }[] = [
    {
      method: 'GET',
      pattern: '/api/scenarios',
      value: { handler: ({ res }) => sendJson(res, 200, opts.scenarios) },
    },
    {
      method: 'GET',
      pattern: '/api/hosted/status',
      value: {
        handler: ({ res }) =>
          sendJson(res, 200, {
            hosted: config.hosted !== undefined,
            ephemeral: config.hosted !== undefined && !config.hosted.persistent,
            tracker: opts.tracker !== undefined && opts.tracker.servers.length > 0,
          }),
      },
    },
    {
      method: 'POST',
      pattern: '/api/sandbox',
      value: {
        limited: 'create',
        handler: async ({ res }) => {
          const r = await registry.create();
          if (!r.ok) return fail(res, 503, 'capacity');
          sendJson(res, 201, { id: r.id });
        },
      },
    },
    {
      method: 'POST',
      pattern: '/api/sandbox/:id/scenario/:name',
      value: {
        limited: 'run',
        handler: async ({ res, params }) => {
          const name = params['name'] ?? '';
          if (!SCENARIO_NAME.test(name) || !scenarioNames.has(name)) return fail(res, 404, 'unknown_scenario');
          if (activeRuns >= maxRuns) return fail(res, 503, 'busy');
          activeRuns++;
          let r: RunResult | undefined;
          const release = (): void => { activeRuns--; };
          try {
            r = await registry.run(params['id'] ?? '', name);
          } finally {
            if (r?.ok === false && r.reason === 'timeout') void r.settled.then(release);
            else release();
          }
          if (r.ok) return sendJson(res, 200, r.trace);
          switch (r.reason) {
            case 'not_found':
              return fail(res, 404, 'not_found');
            case 'busy':
              return fail(res, 409, 'busy');
            case 'timeout':
              return fail(res, 504, 'run_timeout');
            default:
              return fail(res, 500, 'run_failed');
          }
        },
      },
    },
    {
      method: 'GET',
      pattern: '/api/sandbox/:id/events',
      value: {
        handler: ({ req, res, params }) => {
          const id = params['id'] ?? '';
          if ((streams.get(id) ?? 0) >= MAX_EVENT_STREAMS) return fail(res, 429, 'too_many_streams');
          const stop = openSse(req, res, registry, id, { keepAliveMs });
          if (stop === undefined) return fail(res, 404, 'not_found');
          streams.set(id, (streams.get(id) ?? 0) + 1);
          stoppers.add(stop);
          res.on('close', () => {
            stoppers.delete(stop);
            const n = (streams.get(id) ?? 1) - 1;
            if (n <= 0) streams.delete(id);
            else streams.set(id, n);
          });
        },
      },
    },
    {
      method: 'POST',
      pattern: '/api/sandbox/:id/reset',
      value: {
        limited: 'run',
        handler: async ({ res, params }) => {
          const r = await registry.reset(params['id'] ?? '');
          if (r === 'not_found') return fail(res, 404, 'not_found');
          if (r === 'busy') return fail(res, 409, 'busy');
          res.writeHead(204);
          res.end();
        },
      },
    },
  ];
  const router = createRouter(routes);

  /** Origin for absolute feed links: the configured public origin, else the already validated Host header. */
  const trackerBaseUrl = (req: IncomingMessage): string => {
    const configured = config.hosted?.publicBaseUrl;
    if (configured !== undefined) return configured;
    return `${config.hsts ? 'https' : 'http'}://${req.headers.host ?? ''}`;
  };

  async function serveTracker(req: IncomingMessage, res: ServerResponse, path: string, method: string): Promise<void> {
    if (method !== 'GET' && method !== 'HEAD') return fail(res, 405, 'method_not_allowed', { Allow: 'GET, HEAD' });
    const t = limiter.take('tracker', clientIp(req));
    if (!t.ok) return fail(res, 429, 'rate_limited', { 'Retry-After': t.retryAfterSeconds });
    let type: string;
    let body: string;
    if (path === TRACKER_CSS_ROUTE) {
      type = 'text/css; charset=utf-8';
      body = TRACKER_CSS;
    } else if (path === '/tracker.rss') {
      type = 'application/rss+xml; charset=utf-8';
      const rows: TrackerHistoryRow[] = opts.tracker === undefined ? [] : await opts.tracker.store.listHistory(undefined, MAX_RSS_ITEMS);
      body = renderTrackerRss(rows, { baseUrl: trackerBaseUrl(req) });
    } else {
      type = 'text/html; charset=utf-8';
      const servers = opts.tracker?.servers ?? [];
      const byAlias = new Map<string, TrackerHistoryRow[]>();
      if (opts.tracker !== undefined) {
        for (const s of servers) byAlias.set(s.alias, await opts.tracker.store.listHistory(s.alias, MAX_PAGE_ROWS_PER_SERVER));
      }
      body = renderTrackerPage(servers, byAlias);
    }
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'public, max-age=60',
    });
    res.end(method === 'HEAD' ? undefined : body);
  }

  async function handle(req: IncomingMessage, res: ServerResponse, note: { route: string; sandbox?: string }): Promise<void> {
    setSecurityHeaders(res, { hsts: config.hsts });
    const method = req.method ?? 'GET';
    const rawPath = (req.url ?? '/').split('?')[0] ?? '/';
    if (rawPath === '/healthz') {
      note.route = '/healthz';
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(method === 'HEAD' ? undefined : 'ok');
      return;
    }
    if (!hostAllowed(req.headers.host, config.allowedHosts)) return fail(res, 403, 'host_not_allowed');
    if (method !== 'GET' && method !== 'HEAD' && !originAllowed(req.headers.origin, config.allowedHosts)) {
      return fail(res, 403, 'origin_not_allowed');
    }
    if (rawPath === '/tracker' || rawPath === '/tracker.rss' || rawPath === TRACKER_CSS_ROUTE) {
      note.route = rawPath;
      return serveTracker(req, res, rawPath, method);
    }
    if (hosted !== undefined && (await hosted.handle(req, res, rawPath, note))) return;
    const m = router.match(method, rawPath);
    if (m.kind === 'method_not_allowed') {
      note.route = 'api';
      return fail(res, 405, 'method_not_allowed', { Allow: m.allow.join(', ') });
    }
    if (m.kind === 'not_found') {
      const isApi = rawPath === '/api' || rawPath.startsWith('/api/');
      if (isApi) return fail(res, 404, 'not_found');
      if (method !== 'GET' && method !== 'HEAD') return fail(res, 405, 'method_not_allowed', { Allow: 'GET, HEAD' });
      note.route = 'static';
      let filePath = rawPath;
      if (rawPath === '/watch') filePath = '/index.html';
      if (rawPath === '/setup-guide') filePath = '/setup-guide.html';
      if (rawPath === '/connect') filePath = hosted === undefined ? '/connect-unavailable.html' : '/app.html';
      if (!(await serveStatic(config.dashboardDist, filePath, method === 'HEAD', res))) fail(res, 404, 'not_found');
      return;
    }
    note.route = m.route.pattern;
    note.sandbox = shortId(m.params['id']);
    const { handler, limited } = m.route.value;
    if (limited !== undefined) {
      const t = limiter.take(limited, clientIp(req));
      if (!t.ok) return fail(res, 429, 'rate_limited', { 'Retry-After': t.retryAfterSeconds });
    }
    try {
      await readBody(req, BODY_LIMIT);
    } catch (err) {
      if (err instanceof BodyTooLargeError) return fail(res, 413, 'payload_too_large', { Connection: 'close' });
      throw err;
    }
    await handler({ req, res, params: m.params, ip: clientIp(req) });
  }

  const server = createServer((req, res) => {
    const started = performance.now();
    const note: { route: string; sandbox?: string } = { route: 'unmatched' };
    res.on('close', () => {
      sink(
        formatLog({
          method: req.method ?? '?',
          route: note.route,
          status: res.statusCode,
          ms: performance.now() - started,
          ...(note.sandbox !== undefined ? { sandbox: note.sandbox } : {}),
        }),
      );
    });
    handle(req, res, note).catch(() => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      fail(res, 500, 'internal');
    });
  });

  return {
    server,
    hosted,
    async close() {
      for (const stop of [...stoppers]) stop();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      await hosted?.close();
    },
  };
}
