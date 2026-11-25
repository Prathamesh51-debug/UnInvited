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
import type { Gateway } from './proxy.js';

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
}

export interface HttpServeHandle {
  close(): Promise<void>;
  readonly port: number;
}

const DEFAULT_MAX_BODY = 4 * 1024 * 1024;
const DEFAULT_RATE = { windowMs: 10_000, max: 100 };
const MAX_TRACKED_IPS = 10_000;
const LOOPBACK = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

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

export async function startHttpServe(opts: HttpServeOptions): Promise<HttpServeHandle> {
  const host = opts.host ?? '127.0.0.1';
  const loopback = LOOPBACK.has(host.toLowerCase());
  const configured = [...(opts.allowedHosts ?? [])].filter((h) => h !== '');
  if (!loopback && configured.length === 0) {
    throw new Error('ALLOWED_HOSTS is required to bind a non-loopback host');
  }
  const allowed = configured.length > 0 ? configured : localhostAllowedHostnames();
  const maxBody = opts.maxBodyBytes ?? DEFAULT_MAX_BODY;
  const tokenOf = opts.getToken ?? bearerFromHeader;
  const rateOk = createRateLimiter(opts.rateLimit ?? DEFAULT_RATE, Date.now);

  async function handle(req: IncomingMessage): Promise<Response> {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://gateway.invalid');
    } catch {
      return plain(400, 'bad request');
    }
    let webReq: Request;
    try {
      webReq = toWebRequest(req, url);
    } catch {
      return plain(400, 'bad request');
    }
    const badHost = hostHeaderValidationResponse(webReq, allowed);
    if (badHost !== undefined) return badHost;
    const badOrigin = originValidationResponse(webReq, allowed);
    if (badOrigin !== undefined) return badOrigin;
    if (!rateOk(req.socket.remoteAddress ?? 'unknown')) return plain(429, 'too many requests', { 'retry-after': '10' });

    if (url.pathname !== '/mcp') return plain(404, 'not found');
    // Stateless: no server-initiated stream and no transport session to delete.
    if (webReq.method !== 'POST') return plain(405, 'method not allowed', { allow: 'POST' });

    const token = tokenOf(req.headers['authorization']);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: maxBody,
    });
    try {
      return await requestContext.run({ token }, async () => {
        await opts.gateway.connect(transport);
        return transport.handleRequest(webReq);
      });
    } finally {
      await transport.close().catch(() => {});
    }
  }

  const server: HttpServer = createServer((req, res) => {
    handle(req)
      .catch(() => plain(500, 'internal error'))
      .then((r) => writeWebResponse(res, r))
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
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
