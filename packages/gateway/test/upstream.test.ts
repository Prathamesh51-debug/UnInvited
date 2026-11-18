import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { Server } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HttpServerConfig, StdioServerConfig } from '../src/config.js';
import { defaultConnector, listAllTools, resolveIdentity } from '../src/upstream.js';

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

  it('accepts a pinned npx command and rejects http', async () => {
    const npx: StdioServerConfig = { alias: 'a', transport: 'stdio', command: 'npx', args: ['some-pkg@1.2.3'] };
    expect((await resolveIdentity(npx, dir)).ok).toBe(true);
    const http: HttpServerConfig = { alias: 'h', transport: 'http', url: 'http://localhost:1/mcp' };
    expect(await resolveIdentity(http, dir)).toMatchObject({ ok: false, reason: 'identity_error', detail: 'transport_unsupported' });
  });
});

describe('defaultConnector', () => {
  it('rejects http with transport_unsupported', async () => {
    const http: HttpServerConfig = { alias: 'h', transport: 'http', url: 'http://localhost:1/mcp' };
    await expect(defaultConnector(http, dir)).rejects.toThrow('transport_unsupported');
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
