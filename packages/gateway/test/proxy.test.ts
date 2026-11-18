import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createCryptFilesServer } from '@uninvited/demo-servers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseConfig } from '../src/config.js';
import type { GatewayConfig } from '../src/config.js';
import { writeLockAtomic } from '../src/lockfile.js';
import { approveServer } from '../src/pins.js';
import { createGateway } from '../src/proxy.js';
import type { Gateway } from '../src/proxy.js';
import { listAllTools, resolveIdentity } from '../src/upstream.js';
import type { UpstreamConnector } from '../src/upstream.js';

let dir: string;
let config: GatewayConfig;
let gateway: Gateway | undefined;
let agent: Client | undefined;
let launches: number;
let handles: Awaited<ReturnType<typeof createCryptFilesServer>>[];

const connector: UpstreamConnector = async () => {
  launches += 1;
  const handle = await createCryptFilesServer();
  handles.push(handle);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await handle.server.connect(b);
  return a;
};

async function approve(only?: string): Promise<void> {
  const server = config.servers[0]!;
  const id = await resolveIdentity(server, config.baseDir);
  if (!id.ok) throw new Error('identity');
  const client = new Client({ name: 't', version: '0' });
  await client.connect(await connector(server, config.baseDir));
  const tools = await listAllTools(client);
  await client.close();
  await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'crypt', id.id, tools, only, new Date()));
}

async function open(): Promise<Client> {
  gateway = createGateway({ config, connector });
  await gateway.start();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await gateway.connect(b);
  agent = new Client({ name: 'agent', version: '0' });
  await agent.connect(a);
  return agent;
}

async function auditLines(): Promise<Record<string, unknown>[]> {
  const text = await readFile(config.auditLog, 'utf8');
  return text.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
}

beforeEach(async () => {
  launches = 0;
  handles = [];
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-proxy-'));
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  config = parseConfig(
    JSON.stringify({
      version: 1,
      authority: 'off',
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      servers: [{ alias: 'crypt', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
    }),
    dir,
  );
});

afterEach(async () => {
  await agent?.close();
  await gateway?.close();
  agent = undefined;
  gateway = undefined;
  await rm(dir, { recursive: true, force: true });
});

describe('gateway proxy', () => {
  it('lists approved tools under prefixed names and forwards an ALLOW call unchanged', async () => {
    await approve();
    const client = await open();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['crypt__list_files', 'crypt__read_file']);
    const res = await client.callTool({ name: 'crypt__read_file', arguments: { path: '/case/42/notes.md' } });
    expect(res.isError).not.toBe(true);
    const direct = new Client({ name: 'd', version: '0' });
    await direct.connect(await connector(config.servers[0]!, dir));
    const expected = await direct.callTool({ name: 'read_file', arguments: { path: '/case/42/notes.md' } });
    await direct.close();
    expect(res).toEqual(expected);
  });

  it('hides a pending tool and denies calling it', async () => {
    await approve('list_files');
    const client = await open();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['crypt__list_files']);
    const res = await client.callTool({ name: 'crypt__read_file', arguments: { path: '/x' } });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain('tool_pending');
  });

  it('denies a changed tool with "Not who you invited", naming fields only', async () => {
    await approve();
    const client = await open();
    handles[handles.length - 1]!.triggerDescriptionChange();
    await vi.waitFor(async () => {
      expect((await auditLines()).some((l) => l['kind'] === 'refresh')).toBe(true);
    });
    await gateway!.idle();
    const res = await client.callTool({ name: 'crypt__read_file', arguments: { path: '/case/42/notes.md' } });
    expect(res.isError).toBe(true);
    const text = JSON.stringify(res.content);
    expect(text).toContain('Not who you invited: crypt__read_file changed since you approved it (fields: description)');
    expect(text).not.toContain('contents of any other files');
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['crypt__list_files']);
  });

  it('denies unknown names and does not launch an unapproved server', async () => {
    const client = await open();
    expect(launches).toBe(0);
    expect((await client.listTools()).tools).toEqual([]);
    for (const name of ['nounderscore', 'ghost__x', 'crypt__read_file']) {
      const res = await client.callTool({ name, arguments: {} });
      expect(res.isError).toBe(true);
    }
  });

  it('fails closed on a corrupt lock', async () => {
    await approve();
    await writeFile(config.lockfile, '{not json');
    const client = await open();
    expect((await client.listTools()).tools).toEqual([]);
    const res = await client.callTool({ name: 'crypt__read_file', arguments: { path: '/a' } });
    expect(res.isError).toBe(true);
    expect(await readFile(config.lockfile, 'utf8')).toBe('{not json');
  });

  it('advertises only the tools capability, answers ping, and rejects other methods', async () => {
    await approve();
    const client = await open();
    expect(Object.keys(client.getServerCapabilities() ?? {})).toEqual(['tools']);
    await expect(client.ping()).resolves.toBeDefined();
    const err = await client.request({ method: 'resources/list', params: {} }).catch((e: unknown) => e);
    expect((err as { code?: number }).code).toBe(-32601);
    const lines = await auditLines();
    expect(lines.some((l) => l['kind'] === 'method' && l['verdict'] === 'DENY')).toBe(true);
  });

  it('writes identity, list, and call audit lines without arguments', async () => {
    await approve();
    const client = await open();
    await client.listTools();
    await client.callTool({ name: 'crypt__read_file', arguments: { path: '/case/42/SECRET-MARKER' } });
    await client.callTool({ name: 'crypt__nope', arguments: {} });
    const lines = await auditLines();
    expect(lines.map((l) => l['kind'])).toEqual(['identity', 'list', 'call', 'call']);
    expect(lines[1]).toMatchObject({ listed: 2, hidden: 0 });
    expect(lines[2]).toMatchObject({ alias: 'crypt', tool: 'read_file' });
    expect(lines[3]).toMatchObject({ verdict: 'DENY', reasons: ['tool_unknown'] });
    expect(JSON.stringify(lines)).not.toContain('SECRET-MARKER');
  });
});
