// Security headers, body limits, and the route table type for the console server.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ConsoleBackend } from './backend.js';

// Same policy as apps/dashboard-server/src/headers.ts.
export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
  "base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_LIVE_STREAMS = 4;

/** Sets the security headers on every response. API responses also get Cache-Control: no-store. */
export function setSecurityHeaders(res: Pick<ServerResponse, 'setHeader'>, opts: { api: boolean }): void {
  res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  if (opts.api) res.setHeader('Cache-Control', 'no-store');
}

/** Failure while reading a request body; `status` is the HTTP status to answer. */
export class BodyError extends Error {
  readonly status: 400 | 413 | 415;
  constructor(status: 400 | 413 | 415) {
    super(`body error ${status}`);
    this.name = 'BodyError';
    this.status = status;
  }
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Checks size and type from the headers alone, before any byte is read. Throws BodyError. */
export function checkBodyHeaders(req: Pick<IncomingMessage, 'method' | 'headers'>, maxBytes = MAX_BODY_BYTES): void {
  const length = req.headers['content-length'];
  if (length !== undefined) {
    if (!/^\d+$/.test(length)) throw new BodyError(400);
    if (Number(length) > maxBytes) throw new BodyError(413);
  }
  if (!MUTATING.has((req.method ?? 'GET').toUpperCase())) return;
  // A request that carries a body must declare JSON. Body-less calls (DELETE, the client sends no type) pass.
  const hasBody = (length !== undefined && Number(length) > 0) || req.headers['transfer-encoding'] !== undefined;
  if (!hasBody) return;
  const type = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/json') throw new BodyError(415);
}

/** Reads a JSON body of at most `maxBytes`. Returns undefined for an empty body. Throws BodyError. */
export async function readJsonBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  checkBodyHeaders(req, maxBytes);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    total += buf.length;
    if (total > maxBytes) {
      req.destroy();
      throw new BodyError(413);
    }
    chunks.push(buf);
  }
  if (total === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new BodyError(400);
  }
}

export interface RouteContext {
  backend: ConsoleBackend;
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  req: IncomingMessage;
  res: ServerResponse;
}

/** `{status, body}` is sent as JSON; 'handled' means the handler already wrote the response (streams). */
export type RouteResult = { status: number; body?: unknown } | 'handled';

export interface RouteDef {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** Path template, e.g. `/api/servers/:alias/tools`. */
  pattern: string;
  /** Only POST /api/session is public. */
  public?: boolean;
  handler(ctx: RouteContext): Promise<RouteResult>;
}
