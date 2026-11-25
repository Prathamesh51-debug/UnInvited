import { request } from 'node:http';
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
import { currentBearerToken, startHttpServe } from '../src/http-serve.js';
import type { HttpServeHandle, HttpServeOptions } from '../src/http-serve.js';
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
