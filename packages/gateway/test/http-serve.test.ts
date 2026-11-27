import { request } from 'node:http';
import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createAuthority, loadOrCreateRootKey } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import { createCryptFilesServer } from '@uninvited/demo-servers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAuthorityCheck } from '../src/authority-check.js';
import { parseConfig } from '../src/config.js';
import type { GatewayConfig } from '../src/config.js';
import { createEventsAuthorizer } from '../src/events-auth.js';
import { createGatewayEvents } from '../src/events.js';
import type { GatewayEvents } from '../src/events.js';
import { bearerFromHeader, createMcpHandler, currentBearerToken, startHttpServe } from '../src/http-serve.js';
import type { HttpServeHandle, HttpServeOptions, McpHandlerOptions } from '../src/http-serve.js';
import { writeLockAtomic } from '../src/lockfile.js';
import { approveServer } from '../src/pins.js';
import { createGateway } from '../src/proxy.js';
import type { Gateway } from '../src/proxy.js';
import { listAllTools, resolveIdentity } from '../src/upstream.js';
import type { UpstreamConnector } from '../src/upstream.js';

const SESSION = 'session-abcdef12';
const readCall = { name: 'crypt__read_file', arguments: { path: '/case/42/notes.md' } };

let dir: string;
let config: GatewayConfig;
let gateway: Gateway;
let http: HttpServeHandle | undefined;
let clients: Client[];
let handles: Awaited<ReturnType<typeof createCryptFilesServer>>[];
let authority: Authority;
let rootPrivate: Parameters<Authority['invite']>[0];
let rootPublic: Parameters<Authority['parse']>[1];

const connector: UpstreamConnector = async () => {
  const handle = await createCryptFilesServer();
  handles.push(handle);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await handle.server.connect(b);
  return a;
};

async function approve(): Promise<void> {
  const server = config.servers[0]!;
  const id = await resolveIdentity(server, config.baseDir);
  if (!id.ok) throw new Error('identity');
  const client = new Client({ name: 't', version: '0' });
  await client.connect(await connector(server, config.baseDir));
  const tools = await listAllTools(client);
  await client.close();
  await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'crypt', id.id, tools, undefined, new Date()));
}

function mint(): string {
  return authority.serialize(
    authority.invite(rootPrivate, {
      tools: ['crypt__read_file'],
      resourcePrefixes: ['/case/42/'],
      expiresAt: new Date(Date.now() + 3600_000),
      session: SESSION,
    }),
  );
}

async function serve(extra: Partial<HttpServeOptions> = {}): Promise<HttpServeHandle> {
  http = await startHttpServe({ gateway, port: 0, ...extra });
  return http;
}

async function connectClient(port: number, token?: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
    requestInit: token === undefined ? {} : { headers: { Authorization: `Bearer ${token}` } },
  });
  const c = new Client({ name: 'agent', version: '0' });
  await c.connect(transport);
  clients.push(c);
  return c;
}

function raw(
  port: number,
  o: { method?: string; path?: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, method: o.method ?? 'POST', path: o.path ?? '/mcp', headers: o.headers ?? {} },
      (res) => {
        let text = '';
        res.on('data', (d: Buffer) => (text += d.toString('utf8')));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      },
    );
    req.on('error', reject);
    req.end(o.body);
  });
}

const listBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
const jsonHeaders = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };

beforeEach(async () => {
  handles = [];
  clients = [];
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-http-'));
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  config = parseConfig(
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
  await approve();
  gateway = createGateway({
    config,
    connector,
    authority: createAuthorityCheck({
      authority,
      rootPublicKey: keys.publicKey,
      resources: config.resources,
      getToken: currentBearerToken,
      session: SESSION,
      now: () => new Date(),
    }),
  });
  await gateway.start();
});

afterEach(async () => {
  for (const c of clients) await c.close().catch(() => {});
  await http?.close();
  http = undefined;
  await gateway.close();
  await rm(dir, { recursive: true, force: true });
});

describe('http-serve', () => {
  it('binds a port and serves tools/list and an allowed tools/call over real HTTP', async () => {
    const h = await serve();
    expect(h.port).toBeGreaterThan(0);
    const c = await connectClient(h.port, mint());
    expect((await c.listTools()).tools.map((t) => t.name)).toContain('crypt__read_file');
    const res = await c.callTool(readCall);
    expect(res.isError).not.toBe(true);
  });

  it('denies a call with no token with the same text as stdio', async () => {
    const c = await connectClient((await serve()).port);
    const res = await c.callTool(readCall);
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain('UnInvited denied crypt__read_file: no invitation');
  });

  it('denies an invalid token and never echoes it', async () => {
    const bad = 'not-a-real-token-SECRETMARKER';
    const c = await connectClient((await serve()).port, bad);
    const res = await c.callTool(readCall);
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain('token_invalid');
    expect(JSON.stringify(res.content)).not.toContain('SECRETMARKER');
    expect(await readFile(config.auditLog, 'utf8')).not.toContain('SECRETMARKER');
  });

  it('denies a token minted for another session', async () => {
    const other = authority.serialize(
      authority.invite(rootPrivate, {
        tools: ['crypt__read_file'],
        resourcePrefixes: ['/case/42/'],
        expiresAt: new Date(Date.now() + 3600_000),
        session: 'another-session-99',
      }),
    );
    const c = await connectClient((await serve()).port, other);
    expect((await c.callTool(readCall)).isError).toBe(true);
  });

  it('denies MCP methods other than tools traffic', async () => {
    const c = await connectClient((await serve()).port, mint());
    await expect(c.request({ method: 'resources/list', params: {} } as never)).rejects.toThrow();
  });

  it('keeps a changed tool quarantined over HTTP even with a valid token', async () => {
    const c = await connectClient((await serve()).port, mint());
    expect((await c.callTool(readCall)).isError).not.toBe(true);
    handles[handles.length - 1]!.triggerDescriptionChange();
    await new Promise((r) => setTimeout(r, 100));
    await gateway.idle();
    const res = await c.callTool(readCall);
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain('Not who you invited');
    expect((await c.callTool(readCall)).isError).toBe(true);
  });

  it('rejects a disallowed Host and a disallowed Origin before the proxy', async () => {
    const h = await serve();
    const badHost = await raw(h.port, { headers: { ...jsonHeaders, host: 'evil.example' }, body: listBody });
    expect(badHost.status).toBe(403);
    const badOrigin = await raw(h.port, { headers: { ...jsonHeaders, origin: 'http://evil.example' }, body: listBody });
    expect(badOrigin.status).toBe(403);
    const ok = await raw(h.port, { headers: { ...jsonHeaders, origin: 'http://localhost:3000' }, body: listBody });
    expect(ok.status).toBe(200);
  });

  it('rejects a body over the configured limit', async () => {
    const h = await serve({ maxBodyBytes: 200 });
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { pad: 'x'.repeat(500) } });
    const r = await raw(h.port, { headers: jsonHeaders, body });
    expect(r.status).toBe(413);
  });

  it('answers 429 past the per-IP rate limit', async () => {
    const h = await serve({ rateLimit: { windowMs: 60_000, max: 3 } });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await raw(h.port, { headers: jsonHeaders, body: listBody })).status);
    expect(statuses.slice(0, 3)).toEqual([200, 200, 200]);
    expect(statuses.slice(3)).toEqual([429, 429]);
  });

  it('returns 404 for other paths and 405 for non-POST on /mcp', async () => {
    const h = await serve();
    expect((await raw(h.port, { method: 'GET', path: '/other' })).status).toBe(404);
    expect((await raw(h.port, { method: 'GET' })).status).toBe(405);
    expect((await raw(h.port, { method: 'DELETE' })).status).toBe(405);
  });

  it('refuses a non-loopback host without allowed hosts, and accepts one with them', async () => {
    await expect(startHttpServe({ gateway, port: 0, host: '0.0.0.0' })).rejects.toThrow(/ALLOWED_HOSTS/);
    http = await startHttpServe({ gateway, port: 0, host: '0.0.0.0', allowedHosts: ['gateway.example'] });
    const r = await raw(http.port, { headers: { ...jsonHeaders, host: 'localhost' }, body: listBody });
    expect(r.status).toBe(403);
    const ok = await raw(http.port, { headers: { ...jsonHeaders, host: 'gateway.example' }, body: listBody });
    expect(ok.status).toBe(200);
  });
});

// ---- /events ----

function mintEvents(session = SESSION, tools = ['uninvited__events']): string {
  return authority.serialize(
    authority.invite(rootPrivate, {
      tools,
      resourcePrefixes: ['/events/'],
      expiresAt: new Date(Date.now() + 3600_000),
      session,
    }),
  );
}

interface Stream {
  status: number;
  res: IncomingMessage;
  text(): string;
  close(): void;
}

function openEvents(
  port: number,
  o: { path?: string; token?: string; headers?: Record<string, string>; pause?: boolean } = {},
): Promise<Stream> {
  const headers = { ...(o.token === undefined ? {} : { authorization: `Bearer ${o.token}` }), ...o.headers };
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: o.path ?? '/events', headers }, (res) => {
      let buf = '';
      if (o.pause === true) res.pause();
      res.on('data', (d: Buffer) => (buf += d.toString('utf8')));
      res.on('error', () => {});
      resolve({ status: res.statusCode ?? 0, res, text: () => buf, close: () => req.destroy() });
    });
    req.on('error', reject);
    req.end();
  });
}

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('http-serve /events', () => {
  let events: GatewayEvents;
  let open: Stream[];
  beforeEach(() => {
    events = createGatewayEvents(5);
    open = [];
  });
  afterEach(() => {
    for (const s of open) s.close();
  });

  async function serveEvents(extra: Partial<HttpServeOptions> = {}): Promise<HttpServeHandle> {
    return serve({
      events,
      authorizeEvents: createEventsAuthorizer({ authority, rootPublicKey: rootPublic, session: SESSION, now: () => new Date() }),
      ...extra,
    });
  }
  async function stream(h: HttpServeHandle, o: Parameters<typeof openEvents>[1] = { token: mintEvents() }): Promise<Stream> {
    const s = await openEvents(h.port, o);
    open.push(s);
    return s;
  }
  const ev = (tool: string, ts = new Date().toISOString()) => ({ kind: 'call_allowed' as const, ts, alias: 'crypt', tool });

  it('streams an event emitted after connection, as text/event-stream', async () => {
    const h = await serveEvents();
    const s = await stream(h);
    expect(s.status).toBe(200);
    expect(s.res.headers['content-type']).toContain('text/event-stream');
    events.emit(ev('read_file'));
    await until(() => s.text().includes('data: '));
    expect(s.text()).toContain('"tool":"read_file"');
  });

  it('sends only the five event fields, never extra data', async () => {
    const h = await serveEvents();
    const s = await stream(h);
    events.emit({ ...ev('t'), args: { secret: 'ARGVALUE' }, token: 'TOKENVALUE' } as never);
    await until(() => s.text().includes('data: '));
    expect(s.text()).not.toContain('ARGVALUE');
    expect(s.text()).not.toContain('TOKENVALUE');
  });

  it('sends keep-alive comments at the heartbeat interval', async () => {
    const h = await serveEvents({ heartbeatMs: 30 });
    const s = await stream(h);
    await until(() => s.text().includes(': keep-alive'));
  });

  it('replays retained events newer than ?since= and survives a since older than the buffer', async () => {
    for (let i = 0; i < 8; i++) events.emit(ev(`t${i}`, new Date(Date.UTC(2030, 0, 1, 0, 0, i)).toISOString()));
    const h = await serveEvents();
    const all = await stream(h, { token: mintEvents(), path: '/events?since=1990-01-01T00:00:00Z' });
    await until(() => all.text().includes('"tool":"t7"'));
    expect(all.text()).not.toContain('"tool":"t2"'); // evicted: the buffer holds 5
    expect(all.text()).toContain('"tool":"t3"');
    const some = await stream(h, { token: mintEvents(), path: '/events?since=2030-01-01T00:00:05Z' });
    await until(() => some.text().includes('"tool":"t7"'));
    expect(some.text()).not.toContain('"tool":"t5"');
    const none = await stream(h, { token: mintEvents() });
    await until(() => none.text().includes(': connected'));
    expect(none.text()).not.toContain('data: ');
  });

  it('rejects a malformed ?since= with 400', async () => {
    const h = await serveEvents();
    expect((await stream(h, { token: mintEvents(), path: '/events?since=banana' })).status).toBe(400);
  });

  it('applies the same Host and Origin checks as /mcp', async () => {
    const h = await serveEvents();
    expect((await stream(h, { token: mintEvents(), headers: { host: 'evil.example' } })).status).toBe(403);
    expect((await stream(h, { token: mintEvents(), headers: { origin: 'http://evil.example' } })).status).toBe(403);
    expect((await stream(h, { token: mintEvents(), headers: { origin: 'http://localhost:3000' } })).status).toBe(200);
  });

  it('denies without a valid events invitation and never echoes the token', async () => {
    const h = await serveEvents();
    const junk = 'not-a-token-SECRETMARKER';
    for (const token of [undefined, junk, mint(), mintEvents('another-session-99')]) {
      const s = await stream(h, token === undefined ? {} : { token });
      expect(s.status).toBe(401);
      await new Promise((r) => setTimeout(r, 20));
      expect(s.text()).not.toContain('SECRETMARKER');
      expect(s.text()).not.toContain(token ?? 'x-none');
    }
    expect(h.eventClients).toBe(0);
  });

  it('denies every request when no authorizer is configured, and 404s without an event bus', async () => {
    const h = await serve({ events });
    expect((await stream(h, { token: mintEvents() })).status).toBe(401);
    await h.close();
    http = undefined;
    const h2 = await serve();
    expect((await stream(h2, { token: mintEvents() })).status).toBe(404);
  });

  it('rejects non-GET methods on /events', async () => {
    const h = await serveEvents();
    expect((await raw(h.port, { method: 'POST', path: '/events' })).status).toBe(405);
  });

  it('caps concurrent streams and frees a slot when one disconnects', async () => {
    const h = await serveEvents({ maxEventClients: 2 });
    const a = await stream(h);
    await stream(h);
    expect((await stream(h)).status).toBe(503);
    a.close();
    await until(() => h.eventClients === 1);
    expect((await stream(h)).status).toBe(200);
  });

  it('unsubscribes on disconnect: no listener leak', async () => {
    let live = 0;
    const base = events;
    events = {
      emit: (e) => base.emit(e),
      history: () => base.history(),
      subscribe: (fn) => {
        live++;
        const off = base.subscribe(fn);
        return () => {
          live--;
          off();
        };
      },
    };
    const h = await serveEvents({ heartbeatMs: 20 });
    const streams = [await stream(h), await stream(h), await stream(h)];
    await until(() => live === 3);
    for (const s of streams) s.close();
    await until(() => live === 0 && h.eventClients === 0);
  });

  it('disconnects a client that stops reading instead of buffering without bound', async () => {
    const h = await serveEvents({ maxEventBufferBytes: 200_000 });
    await stream(h, { token: mintEvents(), pause: true });
    await until(() => h.eventClients === 1);
    const fast = await stream(h);
    const big = 'x'.repeat(60_000);
    for (let i = 0; i < 3000 && h.eventClients === 2; i++) {
      events.emit(ev(big));
      await new Promise((r) => setImmediate(r));
    }
    await until(() => h.eventClients === 1);
    expect(h.eventClients).toBe(1);
    events.emit(ev('after'));
    await until(() => fast.text().includes('"tool":"after"'));
  });
});

// ---- createMcpHandler directly ----

describe('createMcpHandler', () => {
  let handlerServer: HttpServer | undefined;
  let handlerPort: number;

  /**
   * Spins up a bare node:http server whose sole handler is `createMcpHandler`.
   * This proves the extracted function works without going through `startHttpServe`.
   */
  async function startWithHandler(extra: Partial<McpHandlerOptions> = {}): Promise<number> {
    const rateWindow = { windowMs: 10_000, max: 100 };
    let windowStart = Date.now();
    let counts = new Map<string, number>();
    const rateOk = (ip: string): boolean => {
      const now = Date.now();
      if (now - windowStart >= rateWindow.windowMs) {
        windowStart = now;
        counts = new Map();
      }
      const n = (counts.get(ip) ?? 0) + 1;
      counts.set(ip, n);
      return n <= rateWindow.max;
    };
    const handler = createMcpHandler({
      gateway,
      allowed: ['localhost', '127.0.0.1'],
      rateOk,
      getToken: bearerFromHeader,
      ...extra,
    });
    const srv = createServer((req, res) => {
      handler(req, res).catch(() => res.destroy());
    });
    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        srv.off('error', reject);
        resolve();
      });
    });
    handlerServer = srv;
    const addr = srv.address() as import('node:net').AddressInfo;
    handlerPort = addr.port;
    return handlerPort;
  }

  afterEach(async () => {
    if (handlerServer !== undefined) {
      await new Promise<void>((resolve) => {
        handlerServer!.closeAllConnections();
        handlerServer!.close(() => resolve());
      });
      handlerServer = undefined;
    }
  });

  it('allows an authenticated tool call against a real in-process gateway', async () => {
    const port = await startWithHandler();
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/`), {
      requestInit: { headers: { Authorization: `Bearer ${mint()}` } },
    });
    const c = new Client({ name: 'direct-test', version: '0' });
    await c.connect(transport);
    clients.push(c);
    expect((await c.listTools()).tools.map((t) => t.name)).toContain('crypt__read_file');
    const res = await c.callTool(readCall);
    expect(res.isError).not.toBe(true);
  });

  it('denies a call when rateOk returns false for every IP', async () => {
    const port = await startWithHandler({ rateOk: () => false });
    const r = await raw(port, { headers: jsonHeaders, body: listBody });
    expect(r.status).toBe(429);
  });

  it('rejects a disallowed Host header', async () => {
    const port = await startWithHandler();
    const r = await raw(port, { headers: { ...jsonHeaders, host: 'evil.example' }, body: listBody });
    expect(r.status).toBe(403);
  });

  it('rejects a non-POST method on the handler path', async () => {
    const port = await startWithHandler();
    const r = await raw(port, { method: 'GET', path: '/' });
    expect(r.status).toBe(405);
  });

  it('denies a call with no token (same behaviour as via startHttpServe)', async () => {
    const port = await startWithHandler();
    const c = new Client({ name: 'dt', version: '0' });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/`));
    await c.connect(transport);
    clients.push(c);
    const res = await c.callTool(readCall);
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain('no invitation');
  });
});
