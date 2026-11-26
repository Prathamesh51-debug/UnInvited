// Drives the real dashboard liveApi client against the real console server (LocalBackend) and a real
// HTTP gateway handle (startHttpServe, the code `serve --http` runs) on 127.0.0.1. One event travels
// gateway /events -> console live source -> console /api/live SSE -> liveApi.stream.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { createAuthority, loadOrCreateRootKey } from '@uninvited/authority';
import { createCryptFilesServer } from '@uninvited/demo-servers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/config.js';
import { createLocalBackend } from '../../src/console/index.js';
import { startConsoleServer } from '../../src/console/server.js';
import type { ConsoleServer } from '../../src/console/server.js';
import type { LiveEvent } from '../../src/console/types.js';
import { createEventsAuthorizer } from '../../src/events-auth.js';
import { createGatewayEvents } from '../../src/events.js';
import { startHttpServe } from '../../src/http-serve.js';
import type { HttpServeHandle } from '../../src/http-serve.js';
import { createGateway } from '../../src/proxy.js';
import type { Gateway } from '../../src/proxy.js';

interface LiveApiLike {
  auditHistory(q: { kind?: string; tool?: string; server?: string; limit?: number }): Promise<unknown[]>;
  configureSource(url: string, session?: string): Promise<{ status: string; url?: string }>;
  disconnectSource(): Promise<{ status: string }>;
  stream(onEvent: (e: LiveEvent) => void, onOpen: () => void, signal: AbortSignal): Promise<void>;
}
type CreateLiveApi = (o: { session: string; fetch?: typeof fetch }) => LiveApiLike;

// The dashboard is not a gateway dependency, so it is loaded by path (type-only imports are erased).
const liveApiUrl = pathToFileURL(
  fileURLToPath(new URL('../../../../apps/dashboard/src/console/liveApi.ts', import.meta.url)),
).href;

const SESSION = 'gateway-session-abcdef';
let dir: string;
let gateway: Gateway;
let http: HttpServeHandle | undefined;
let consoleServer: ConsoleServer | undefined;
let abort: AbortController | undefined;

async function until(cond: () => boolean | Promise<boolean>, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-live-e2e-'));
  const text = JSON.stringify({
    version: 1,
    lockfile: 'uninvited.lock',
    auditLog: 'audit.jsonl',
    servers: [{ alias: 'crypt', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
    resources: { crypt: { read_file: { arg: 'path' } } },
  });
  await writeFile(path.join(dir, 'uninvited.config.json'), text);
  await writeFile(
    path.join(dir, 'audit.jsonl'),
    JSON.stringify({ ts: new Date().toISOString(), kind: 'call', alias: 'crypt', tool: 'read_file', verdict: 'ALLOW', reasons: [] }) + '\n',
  );
  gateway = createGateway({
    config: parseConfig(text, dir),
    connector: async () => {
      const h = await createCryptFilesServer();
      const [a, b] = InMemoryTransport.createLinkedPair();
      await h.server.connect(b);
      return a;
    },
  });
});

afterEach(async () => {
  abort?.abort();
  abort = undefined;
  await consoleServer?.close();
  consoleServer = undefined;
  await http?.close();
  http = undefined;
  await gateway.close();
  await rm(dir, { recursive: true, force: true });
});

describe('live relay end to end', () => {
  it('delivers a gateway event to the dashboard liveApi through the console server', async () => {
    const authority = await createAuthority();
    const keyDir = path.join(dir, 'keys');
    const keys = await loadOrCreateRootKey(authority.biscuit, keyDir);
    const events = createGatewayEvents(50);
    http = await startHttpServe({
      gateway,
      port: 0,
      events,
      heartbeatMs: 50,
      authorizeEvents: createEventsAuthorizer({ authority, rootPublicKey: keys.publicKey, session: SESSION, now: () => new Date() }),
    });
    const backend = await createLocalBackend({
      configPath: path.join(dir, 'uninvited.config.json'),
      keyDir,
      authority,
      backoffMs: () => 20,
    });
    consoleServer = await startConsoleServer({ backend, assetsDir: path.join(dir, 'no-ui'), heartbeatMs: 50, log: () => {} });
    const base = `http://127.0.0.1:${consoleServer.port}`;

    const exchange = await fetch(`${base}/api/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: consoleServer.secret }),
    });
    expect(exchange.status).toBe(200);
    const { session } = (await exchange.json()) as { session: string };

    const { createLiveApi } = (await import(/* @vite-ignore */ liveApiUrl)) as { createLiveApi: CreateLiveApi };
    const api = createLiveApi({
      session,
      fetch: (input, init) => fetch(typeof input === 'string' && input.startsWith('/') ? base + input : input, init),
    });

    // Audit query: kind, tool, server, limit.
    const rows = await api.auditHistory({ kind: 'call', tool: 'read_file', server: 'crypt', limit: 10 });
    expect(rows).toHaveLength(1);
    expect(await api.auditHistory({ kind: 'call', tool: 'nope' })).toHaveLength(0);

    abort = new AbortController();
    const got: LiveEvent[] = [];
    let opened = false;
    const streaming = api
      .stream((e) => got.push(e), () => (opened = true), abort.signal)
      .catch((e: unknown) => {
        if (!abort?.signal.aborted) throw e;
      });
    await until(() => opened);

    // Start the live source (POST /api/live/source) and wait for the gateway link.
    const st = await api.configureSource(`http://127.0.0.1:${http.port}/mcp`, SESSION);
    expect(st.url).toBe(`http://127.0.0.1:${http.port}`);
    await until(async () => {
      const r = await fetch(`${base}/api/live/source`, { headers: { Authorization: `Bearer ${session}` } });
      return ((await r.json()) as { status: string }).status === 'connected';
    });

    events.emit({ kind: 'call_allowed', ts: new Date().toISOString(), alias: 'crypt', tool: 'read_file' });
    await until(() => got.length >= 1);
    expect(got[0]).toEqual({ kind: 'call_allowed', ts: got[0]!.ts, alias: 'crypt', tool: 'read_file' });

    // Stop the live source (DELETE /api/live/source).
    expect((await api.disconnectSource()).status).toBe('idle');
    abort.abort();
    await streaming;
  }, 60_000);
});
