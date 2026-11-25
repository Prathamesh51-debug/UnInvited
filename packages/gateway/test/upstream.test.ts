import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { Server } from '@modelcontextprotocol/server';
import { createEchoHttpServer } from '@uninvited/demo-servers';
import type { EchoHttpHandle } from '@uninvited/demo-servers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HttpServerConfig, StdioServerConfig } from '../src/config.js';
import { createDefaultConnector, defaultConnector, listAllTools, resolveIdentity } from '../src/upstream.js';
import { defaultUpstreamPolicy } from '../src/upstream-policy.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'uninvited-upstream-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('resolveIdentity', () => {
  it('changes when a file in identityDir changes, resolving identityDir against baseDir', async () => {
    await writeFile(path.join(dir, 'server.js'), 'one');
    const server: StdioServerConfig = { alias: 'a', transport: 'stdio', command: 'node', args: ['server.js'], identityDir: '.' };
    const before = await resolveIdentity(server, dir);
    await writeFile(path.join(dir, 'server.js'), 'two');
    const after = await resolveIdentity(server, dir);
    expect(before.ok && after.ok).toBe(true);
    if (before.ok && after.ok) expect(after.id).not.toBe(before.id);
  });

  it('gives identity_error for an unpinned npx command', async () => {
    const server: StdioServerConfig = { alias: 'a', transport: 'stdio', command: 'npx', args: ['some-pkg@latest'] };
    expect(await resolveIdentity(server, dir)).toMatchObject({ ok: false, reason: 'identity_error', detail: 'npx_version_latest' });
  });

  it('accepts a pinned npx command', async () => {
    const npx: StdioServerConfig = { alias: 'a', transport: 'stdio', command: 'npx', args: ['some-pkg@1.2.3'] };
    expect((await resolveIdentity(npx, dir)).ok).toBe(true);
  });

  it('gives upstream_unavailable for an http URL the policy rejects, without connecting', async () => {
    let attempts = 0;
    const connector = createDefaultConnector({
      fetch: (async () => {
        attempts++;
        throw new Error('should not connect');
      }) as typeof fetch,
    });
    const http: HttpServerConfig = { alias: 'h', transport: 'http', url: 'http://example.com/mcp' };
    expect(await resolveIdentity(http, dir, connector)).toMatchObject({ ok: false, reason: 'upstream_unavailable', detail: 'host_denied' });
    expect(attempts).toBe(0);
  });
});

describe('http upstream', () => {
  let echo: EchoHttpHandle | undefined;

  afterEach(async () => {
    await echo?.close();
    echo = undefined;
  });

  async function start(): Promise<HttpServerConfig> {
    echo = createEchoHttpServer();
    const { url } = await echo.listen();
    return { alias: 'echo', transport: 'http', url };
  }

  it('lists and calls echo through the default connector', async () => {
    const server = await start();
    const client = new Client({ name: 'c', version: '1.0.0' });
    await client.connect(await defaultConnector(server, dir));
    expect((await listAllTools(client)).map((t) => t.name)).toEqual(['echo']);
    const res = await client.callTool({ name: 'echo', arguments: { text: 'hi' } });
    expect(res.content).toEqual([{ type: 'text', text: 'hi' }]);
    await client.close();
  });

  it('computes a remote identity with the remote_code_unpinned caveat', async () => {
    const server = await start();
    const a = await resolveIdentity(server, dir);
    expect(a.ok).toBe(true);
    if (a.ok) expect(a.caveats).toContain('remote_code_unpinned');
  });

  it('sends a resolved env: header and fails when the variable is unset', async () => {
    const server = await start();
    const seen: string[] = [];
    const spy = (async (input, init) => {
      const h = new Headers(init?.headers);
      const v = h.get('x-api-key');
      if (v !== null) seen.push(v);
      return fetch(input, init);
    }) as typeof fetch;
    const withHeader: HttpServerConfig = { ...server, headers: { 'x-api-key': 'env:UNINVITED_TEST_KEY' } };
    const ok = createDefaultConnector({ fetch: spy, env: { UNINVITED_TEST_KEY: 'k-123' } });
    expect((await resolveIdentity(withHeader, dir, ok)).ok).toBe(true);
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set(['k-123']));

    const missing = createDefaultConnector({ env: {} });
    const out = await resolveIdentity(withHeader, dir, missing);
    expect(out).toMatchObject({ ok: false, reason: 'upstream_unavailable' });
    await expect(missing(withHeader, dir)).rejects.toThrow(/UNINVITED_TEST_KEY/);
  });

  it('reports a server that never responds as unavailable after the connect timeout', async () => {
    const hang = createServer(() => undefined);
    await new Promise<void>((r) => hang.listen(0, '127.0.0.1', r));
    const port = (hang.address() as AddressInfo).port;
    try {
      const connector = createDefaultConnector({ policy: { ...defaultUpstreamPolicy(), connectTimeoutMs: 150 } });
      const out = await resolveIdentity({ alias: 'h', transport: 'http', url: `http://127.0.0.1:${port}/mcp` }, dir, connector);
      expect(out).toMatchObject({ ok: false, reason: 'upstream_unavailable' });
    } finally {
      hang.closeAllConnections();
      await new Promise<void>((r) => hang.close(() => r()));
    }
  });

  it('discards a response over the size cap and fails the call', async () => {
    const server = await start();
    const connector = createDefaultConnector({ policy: { ...defaultUpstreamPolicy(), maxResponseBytes: 400 } });
    const client = new Client({ name: 'c', version: '1.0.0' });
    await client.connect(await connector(server, dir));
    await expect(client.callTool({ name: 'echo', arguments: { text: 'x'.repeat(2000) } })).rejects.toThrow();
    await client.close().catch(() => undefined);
  });
});
async function connect(total: number, pageSize: number): Promise<Client> {
  const server = new Server({ name: 'paged', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler('tools/list', async (request) => {
    const start = request.params?.cursor === undefined ? 0 : Number(request.params.cursor);
    const end = Math.min(start + pageSize, total);
    const tools = [];
    for (let i = start; i < end; i++) tools.push({ name: `t${i}`, inputSchema: { type: 'object' as const } });
    return end < total ? { tools, nextCursor: String(end) } : { tools };
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'c', version: '1.0.0' });
  await client.connect(b);
  return client;
}

describe('listAllTools', () => {
  it('follows nextCursor across pages', async () => {
    const client = await connect(5, 2);
    const tools = await listAllTools(client);
    expect(tools.map((t) => t.name)).toEqual(['t0', 't1', 't2', 't3', 't4']);
    await client.close();
  });

  it('stops with an error past 500 tools', async () => {
    const client = await connect(501, 100);
    await expect(listAllTools(client)).rejects.toThrow(/more than 500/);
    await client.close();
  });
});
