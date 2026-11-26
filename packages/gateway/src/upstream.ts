import path from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/client';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { fingerprintTool, serverIdentity } from '@uninvited/core';
import type { ToolDefinition } from '@uninvited/core';
import type { HttpServerConfig, StdioServerConfig } from './config.js';
import type { ReasonCode } from './decision.js';
import { hashServerFiles } from './hash-files.js';
import { PolicyError, defaultUpstreamPolicy } from './upstream-policy.js';
import type { UpstreamPolicy } from './upstream-policy.js';

export type UpstreamServer = StdioServerConfig | HttpServerConfig;
export type UpstreamConnector = (server: UpstreamServer, baseDir: string) => Promise<Transport>;

export const MAX_TOOL_PAGES = 10;
export const MAX_TOOLS = 500;

export interface HttpUpstreamDeps {
  policy?: UpstreamPolicy;
  fetch?: typeof fetch;
  /** Environment used to resolve `env:NAME` header values. Default `process.env`. */
  env?: NodeJS.ProcessEnv;
}

const ENV_REF = /^env:([A-Za-z_][A-Za-z0-9_]*)$/;

/** Resolves `env:NAME` values. The error names the variable, never a resolved value. */
export function resolveHeaders(headers: Record<string, string> | undefined, env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    const m = ENV_REF.exec(value);
    if (m === null) {
      out[name] = value;
      continue;
    }
    const resolved = env[m[1] as string];
    if (resolved === undefined || resolved === '') throw new Error(`header "${name}" references unset environment variable ${m[1]}`);
    out[name] = resolved;
  }
  return out;
}

/** Errors the body stream once more than `max` bytes have passed through. */
function capBody(body: ReadableStream<Uint8Array>, max: number): ReadableStream<Uint8Array> {
  let seen = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > max) controller.error(new PolicyError('response_too_large', 'upstream response exceeds the size cap'));
        else controller.enqueue(chunk);
      },
    }),
  );
}

export function policedFetch(policy: UpstreamPolicy, base: typeof fetch): typeof fetch {
  return async (input, init) => {
    const controller = new AbortController();
    const outer = init?.signal;
    if (outer) {
      if (outer.aborted) controller.abort(outer.reason);
      else outer.addEventListener('abort', () => controller.abort(outer.reason), { once: true });
    }
    // Connect timeout: the time until response headers arrive.
    const timer = setTimeout(() => controller.abort(new PolicyError('connect_timeout', 'upstream did not respond in time')), policy.connectTimeoutMs);
    let res: Response;
    try {
      res = await base(input, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > policy.maxResponseBytes) {
      void res.body?.cancel().catch(() => undefined);
      throw new PolicyError('response_too_large', 'upstream response exceeds the size cap');
    }
    if (res.body === null) return res;
    return new Response(capBody(res.body, policy.maxResponseBytes), { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}

/**
 * stdio: StdioClientTransport (stderr inherited, never the gateway's stdout).
 * http: checks the URL against the policy before connecting, resolves `env:NAME` headers, and
 * bounds connect time and response size.
 */
export function createDefaultConnector(deps: HttpUpstreamDeps = {}): UpstreamConnector {
  const policy = deps.policy ?? defaultUpstreamPolicy();
  return async (server, baseDir) => {
    if (server.transport === 'http') {
      let url: URL;
      try {
        url = new URL(server.url);
      } catch {
        throw new PolicyError('scheme_denied', 'upstream URL is not valid');
      }
      policy.checkUrl(url);
      const headers = resolveHeaders(server.headers, deps.env ?? process.env);
      return new StreamableHTTPClientTransport(url, {
        requestInit: { headers },
        fetch: policedFetch(policy, deps.fetch ?? fetch),
      });
    }
    return new StdioClientTransport({
      command: server.command,
      args: server.args,
      // A provided env replaces the default one (on Windows that drops PATH), so merge over it.
      env: { ...getDefaultEnvironment(), ...server.env },
      cwd: server.cwd !== undefined ? path.resolve(baseDir, server.cwd) : path.resolve(baseDir),
      stderr: 'inherit',
    });
  };
}

export const defaultConnector: UpstreamConnector = createDefaultConnector();
export type IdentityOutcome =
  | { ok: true; id: string; caveats: readonly string[] }
  | { ok: false; reason: ReasonCode; detail: string };

function identityError(detail: string): IdentityOutcome {
  return { ok: false, reason: 'identity_error', detail };
}

function unavailable(e: unknown): IdentityOutcome {
  const detail = e instanceof PolicyError ? e.reason : e instanceof Error ? e.message : 'cannot reach upstream';
  return { ok: false, reason: 'upstream_unavailable', detail };
}

/** http: connects once through `connector`, lists tools, and hashes the URL with their fingerprints. */
export async function resolveIdentity(
  server: UpstreamServer,
  baseDir: string,
  connector: UpstreamConnector = defaultConnector,
): Promise<IdentityOutcome> {
  if (server.transport === 'http') {
    const client = new Client({ name: 'uninvited-identity', version: '0.0.0' });
    let tools: ToolDefinition[];
    try {
      await client.connect(await connector(server, baseDir));
      tools = await listAllTools(client);
    } catch (e) {
      return unavailable(e);
    } finally {
      await client.close().catch(() => undefined);
    }
    const result = serverIdentity({ kind: 'remote', url: server.url, toolFingerprints: tools.map((t) => fingerprintTool(t)) });
    return result.ok ? { ok: true, id: result.id, caveats: result.caveats } : identityError(result.reason);
  }
  let result;
  if (server.identityDir !== undefined) {
    let files;
    try {
      files = await hashServerFiles(path.resolve(baseDir, server.identityDir));
    } catch (e) {
      return identityError(e instanceof Error ? e.message : 'cannot hash server files');
    }
    result = serverIdentity({ kind: 'local', command: server.command, args: server.args, files });
  } else {
    result = serverIdentity({ kind: 'npx', command: server.command, args: server.args });
  }
  return result.ok ? { ok: true, id: result.id, caveats: result.caveats } : identityError(result.reason);
}

/** Follows nextCursor, at most 10 pages and 500 tools; exceeding either limit throws. */
export async function listAllTools(client: Client): Promise<ToolDefinition[]> {
  const tools: ToolDefinition[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_TOOL_PAGES; page++) {
    const res = await client.listTools(cursor === undefined ? undefined : { cursor });
    for (const t of res.tools) tools.push(t as unknown as ToolDefinition);
    if (tools.length > MAX_TOOLS) throw new Error(`upstream lists more than ${MAX_TOOLS} tools`);
    if (res.nextCursor === undefined || res.nextCursor === null || res.nextCursor === '') return tools;
    cursor = res.nextCursor;
  }
  throw new Error(`upstream lists more than ${MAX_TOOL_PAGES} pages of tools`);
}
