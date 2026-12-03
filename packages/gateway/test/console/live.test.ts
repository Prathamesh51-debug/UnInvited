import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createAuthority, loadOrCreateRootKey } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import { createCryptFilesServer } from '@uninvited/demo-servers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseConfig } from '../../src/config.js';
import { createLiveSource } from '../../src/console/local/live.js';
import type { LiveDeps } from '../../src/console/local/live.js';
import type { LiveEvent, LiveSource } from '../../src/console/types.js';
import { createEventsAuthorizer } from '../../src/events-auth.js';
import { createGatewayEvents } from '../../src/events.js';
import type { GatewayEvents } from '../../src/events.js';
import { startHttpServe } from '../../src/http-serve.js';
import type { HttpServeHandle } from '../../src/http-serve.js';
import { createGateway } from '../../src/proxy.js';
import type { Gateway } from '../../src/proxy.js';
import { defaultUpstreamPolicy } from '../../src/upstream-policy.js';

const SESSION = 'session-abcdef12';
let dir: string;
let authority: Authority;
let rootPrivate: Parameters<Authority['invite']>[0];
let rootPublic: Parameters<Authority['parse']>[1];
let gateway: Gateway;
let http: HttpServeHandle | undefined;
let events: GatewayEvents;
let live: LiveSource | undefined;

const mint = (tool = 'uninvited__events', session?: string): string =>
  authority.serialize(
    authority.invite(rootPrivate, {
      tools: [tool],
      resourcePrefixes: ['/events/'],
      expiresAt: new Date(Date.now() + 3600_000),
      ...(session === undefined ? {} : { session }),
    }),
  );

async function until(cond: () => boolean | Promise<boolean>, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const ev = (tool: string, ts = new Date().toISOString()) => ({ kind: 'call_allowed' as const, ts, alias: 'crypt', tool });

function make(extra: Partial<LiveDeps> = {}): LiveSource {
  live = createLiveSource({ policy: defaultUpstreamPolicy(), mintToken: (s) => mint('uninvited__events', s), backoffMs: () => 20, ...extra });
  return live;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-live-'));
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  const config = parseConfig(
    JSON.stringify({
      version: 1,
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      servers: [{ alias: 'crypt', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
      resources: { crypt: { read_file: { arg: 'path' } } },
    }),
    dir,
  );
  authority = await createAuthority();
  const keys = await loadOrCreateRootKey(authority.biscuit, path.join(dir, 'keys'));
  rootPrivate = keys.privateKey;
  rootPublic = keys.publicKey;
  gateway = createGateway({
    config,
    connector: async () => {
      const h = await createCryptFilesServer();
      const [a, b] = InMemoryTransport.createLinkedPair();
      await h.server.connect(b);
      return a;
    },
  });
  events = createGatewayEvents(50);
});

afterEach(async () => {
  await live?.disconnect();
  live = undefined;
  await http?.close();
  http = undefined;
  await gateway.close();
  await rm(dir, { recursive: true, force: true });
});

async function serve(): Promise<HttpServeHandle> {
  http = await startHttpServe({
    gateway,
    port: 0,
    events,
    heartbeatMs: 50,
    authorizeEvents: createEventsAuthorizer({ authority, rootPublicKey: rootPublic, session: SESSION, now: () => new Date() }),
  });
  return http;
}

describe('live source', () => {
  it('relays events from a real /events stream with five fields only', async () => {
    const h = await serve();
    const src = make({ mintToken: () => mint('uninvited__events', SESSION) });
    const got: LiveEvent[] = [];
    await src.subscribe((e) => got.push(e));
    const st = await src.configure(`http://127.0.0.1:${h.port}/mcp`, SESSION);
    expect(st.url).toBe(`http://127.0.0.1:${h.port}`);
    await until(async () => (await src.status()).status === 'connected');
    events.emit({ ...ev('read_file'), args: { secret: 'ARGVALUE' } } as never);
    await until(() => got.length === 1);
    expect(got[0]).toEqual({ kind: 'call_allowed', ts: got[0]!.ts, alias: 'crypt', tool: 'read_file' });
    expect(JSON.stringify([got, await src.status()])).not.toMatch(/Bearer|ARGVALUE/);
  });

  it('reports unauthorized for an invitation the gateway refuses', async () => {
    const h = await serve();
    const src = make({ mintToken: () => mint('crypt__read_file', SESSION) });
    await src.configure(`http://127.0.0.1:${h.port}`, SESSION);
    await until(async () => (await src.status()).status === 'unauthorized');
    // wrong session: also refused
    const src2 = make({ mintToken: () => mint('uninvited__events', 'another-session-99') });
    await src2.configure(`http://127.0.0.1:${h.port}`);
    await until(async () => (await src2.status()).status === 'unauthorized');
  });

  it('reconnects with ?since= after the gateway restarts and loses no later event', async () => {
    const h = await serve();
    const port = h.port;
    const src = make({ mintToken: () => mint('uninvited__events', SESSION) });
    const got: LiveEvent[] = [];
    await src.subscribe((e) => got.push(e));
    await src.configure(`http://127.0.0.1:${port}`, SESSION);
    await until(async () => (await src.status()).status === 'connected');
    const t0 = new Date(Date.now()).toISOString();
    events.emit(ev('one', t0));
    await until(() => got.length === 1);
    await h.close();
    http = undefined;
    await until(async () => (await src.status()).status === 'disconnected');
    // The event bus survives; one event happened while the stream was down.
    events.emit(ev('two', new Date(Date.parse(t0) + 5).toISOString()));
    http = await startHttpServe({
      gateway,
      port,
      events,
      heartbeatMs: 50,
      authorizeEvents: createEventsAuthorizer({ authority, rootPublicKey: rootPublic, session: SESSION, now: () => new Date() }),
    });
    await until(() => got.length === 2);
    expect(got.map((e) => e.tool)).toEqual(['one', 'two']);
  });

  it('rejects a URL the upstream policy denies and a bad session', async () => {
    const src = make();
    await expect(src.configure('http://example.com/')).rejects.toMatchObject({ code: 'policy_denied' });
    await expect(src.configure('http://user:pw@127.0.0.1:1/')).rejects.toMatchObject({ code: 'policy_denied' });
    await expect(src.configure('not a url')).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(src.configure('http://127.0.0.1:1/', '')).rejects.toMatchObject({ code: 'session_invalid' });
    expect((await src.status()).status).toBe('idle');
  });

  it('cancels an active response reader on disconnect', async () => {
    const cancel = vi.fn();
    const src = make({
      mintToken: () => 'fixture',
      fetch: async () => new Response(new ReadableStream<Uint8Array>({ cancel })),
    });
    await src.configure('http://127.0.0.1:1');
    await until(async () => (await src.status()).status === 'connected');
    await src.disconnect();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect((await src.status()).status).toBe('idle');
  });

  it('applies the byte limit to a complete line and reconnects', async () => {
    let count = 0;
    const src = make({
      mintToken: () => 'fixture',
      maxLineBytes: 128,
      fetch: async () => {
        const event = ++count === 1 ? ev('é'.repeat(32)) : ev('ready');
        return new Response(`data: ${JSON.stringify(event)}\n\n`);
      },
    });
    const tools: Array<string | undefined> = [];
    await src.subscribe((e) => tools.push(e.tool));
    await src.configure('http://127.0.0.1:1');
    await until(() => tools.includes('ready'));
    expect(tools[0]).toBe('ready');
  });

  it('never exposes the Authorization value in status or events', async () => {
    const seen: string[] = [];
    const token = mint('uninvited__events', SESSION);
    const src = make({
      mintToken: () => token,
      fetch: async (_u, init) => {
        seen.push(String((init?.headers as Record<string, string>)['Authorization']));
        return new Response(`data: {"kind":"k","ts":"2030-01-01T00:00:00Z","tool":"t","token":"${token}"}\n\n`, { status: 200 });
      },
    });
    const got: LiveEvent[] = [];
    await src.subscribe((e) => got.push(e));
    const st = await src.configure('http://127.0.0.1:1');
    await until(() => got.length >= 1);
    expect(seen[0]).toBe(`Bearer ${token}`);
    expect(JSON.stringify([st, await src.status(), got])).not.toContain(token);
  });
});
