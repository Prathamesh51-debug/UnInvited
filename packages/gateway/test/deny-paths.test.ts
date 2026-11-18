import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/client';
import { createCryptFilesServer } from '@uninvited/demo-servers';
import type { ToolDefinition } from '@uninvited/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseConfig } from '../src/config.js';
import type { GatewayConfig } from '../src/config.js';
import { writeLockAtomic } from '../src/lockfile.js';
import { approveServer } from '../src/pins.js';
import { createGateway } from '../src/proxy.js';
import type { Gateway } from '../src/proxy.js';
import { listAllTools, resolveIdentity } from '../src/upstream.js';
import type { UpstreamConnector } from '../src/upstream.js';

const SERVERS = fileURLToPath(new URL('../../demo-servers/servers/', import.meta.url));

let dir: string;
let config: GatewayConfig;
let gateway: Gateway | undefined;
let agent: Client | undefined;
let launches: number;
let handles: Awaited<ReturnType<typeof createCryptFilesServer>>[];
/** While set, the gateway's upstream tools/list requests wait for it. */
let gate: Promise<void> | undefined;
let held: (() => void) | undefined;
let heldPromise: Promise<void>;
let lastTools: ToolDefinition[] = [];

function wrap(inner: Transport): Transport {
  const t: Transport = {
    start: () => inner.start(),
    close: () => inner.close(),
    async send(message, options) {
      if ('method' in message && message.method === 'tools/list' && gate !== undefined) {
        held?.();
        await gate;
      }
      return inner.send(message, options);
    },
  };
  Object.defineProperty(t, 'onmessage', {
    set(fn: Transport['onmessage']) {
      inner.onmessage = (message, extra) => {
        const result = (message as { result?: { tools?: ToolDefinition[] } }).result;
        if (result?.tools !== undefined) lastTools = result.tools;
        fn?.(message, extra);
      };
    },
  });
  Object.defineProperty(t, 'onclose', { set: (fn) => void (inner.onclose = fn) });
  Object.defineProperty(t, 'onerror', { set: (fn) => void (inner.onerror = fn) });
  return t;
}

const connector: UpstreamConnector = async () => {
  launches += 1;
  const handle = await createCryptFilesServer();
  handles.push(handle);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await handle.server.connect(b);
  return wrap(a);
};

async function approveAll(): Promise<void> {
  const server = config.servers[0]!;
  const id = await resolveIdentity(server, config.baseDir);
  if (!id.ok) throw new Error('identity');
  const client = new Client({ name: 't', version: '0' });
  await client.connect(await connector(server, config.baseDir));
  const tools = await listAllTools(client);
  await client.close();
  await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'crypt', id.id, tools, undefined, new Date()));
}

async function open(c: UpstreamConnector = connector): Promise<Client> {
  gateway = createGateway({ config, connector: c });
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

/** Triggers the upstream change and waits for the gateway's refresh to finish. */
async function change(): Promise<void> {
  const before = (await auditLines()).filter((l) => l['kind'] === 'refresh').length;
  handles[handles.length - 1]!.triggerDescriptionChange();
  await vi.waitFor(async () => {
    expect((await auditLines()).filter((l) => l['kind'] === 'refresh').length).toBeGreaterThan(before);
  });
  await gateway!.idle();
}

async function call(client: Client, name: string, args: Record<string, unknown> = { path: '/case/42/notes.md' }) {
  const res = await client.callTool({ name, arguments: args });
  return { res, text: JSON.stringify(res.content) };
}

beforeEach(async () => {
  launches = 0;
  handles = [];
  gate = undefined;
  held = undefined;
  lastTools = [];
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-deny-'));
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
  held = undefined;
  await agent?.close();
  await gateway?.close();
  agent = undefined;
  gateway = undefined;
  await rm(dir, { recursive: true, force: true });
});

describe('deny paths', () => {
  it('denies an unknown tool and an unknown alias', async () => {
    await approveAll();
    const client = await open();
    expect((await call(client, 'crypt__ghost')).res.isError).toBe(true);
    expect((await call(client, 'nobody__read_file')).res.isError).toBe(true);
    const calls = (await auditLines()).filter((l) => l['kind'] === 'call');
    expect(calls.map((l) => l['reasons'])).toEqual([['tool_unknown'], ['tool_unknown']]);
  });

  it('answers MethodNotFound and writes a method event for non-tool methods', async () => {
    await approveAll();
    const client = await open();
    for (const method of ['resources/list', 'prompts/list', 'sampling/createMessage']) {
      const err = await client.request({ method, params: {} } as never).catch((e: unknown) => e);
      expect((err as { code?: number }).code).toBe(-32601);
    }
    const events = (await auditLines()).filter((l) => l['kind'] === 'method');
    expect(events).toHaveLength(3);
    expect(events.every((e) => e['verdict'] === 'DENY')).toBe(true);
  });

  it('denies pending and quarantined tools', async () => {
    const server = config.servers[0]!;
    const id = await resolveIdentity(server, config.baseDir);
    if (!id.ok) throw new Error('identity');
    // Identity approved, no tool approved: all pending.
    await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'crypt', id.id, [], undefined, new Date()));
    const client = await open();
    const pendingCall = await call(client, 'crypt__read_file');
    expect(pendingCall.res.isError).toBe(true);
    expect(pendingCall.text).toContain('tool_pending');
    await client.close();
    await gateway?.close();
    // Approve, then change: quarantined, and it stays quarantined.
    await approveAll();
    const c2 = await open();
    await change();
    const first = await call(c2, 'crypt__read_file');
    expect(first.text).toContain('Not who you invited');
    const second = await call(c2, 'crypt__read_file');
    expect(second.text).toContain('Not who you invited');
    const lock = JSON.parse(await readFile(config.lockfile, 'utf8')) as { servers: { crypt: { tools: Record<string, { state: string }> } } };
    expect(lock.servers.crypt.tools['read_file']!.state).toBe('quarantined');
  });

  it('keeps a changed tool quarantined and audits the diff', async () => {
    await approveAll();
    const client = await open();
    await change();
    const { text } = await call(client, 'crypt__read_file');
    expect(text).toContain('(fields: description)');
    expect(text).not.toContain('contents of any other files');
    const denies = (await auditLines()).filter((l) => l['kind'] === 'call' && l['verdict'] === 'DENY');
    const diff = denies[0]!['diff'] as { field: string; before: string; after: string }[];
    expect(diff[0]!.field).toBe('description');
    expect(diff[0]!.after).toContain('contents of any other files');
    expect(denies[0]!['reasons']).toEqual(['tool_quarantined']);
    const again = await call(client, 'crypt__read_file');
    expect(JSON.stringify((await auditLines()).filter((l) => l['kind'] === 'call').at(-1)!['reasons'])).toContain('tool_quarantined');
    expect(again.res.isError).toBe(true);
  });

  it('denies on identity mismatch (code changeling) and never calls the connector', async () => {
    const copy = path.join(dir, 'srv-copy');
    await cp(path.join(SERVERS, 'crypt-files'), copy, { recursive: true });
    const cfg = parseConfig(
      JSON.stringify({
        version: 1,
        authority: 'off',
        lockfile: 'uninvited.lock',
        auditLog: 'audit.jsonl',
        servers: [{ alias: 'crypt', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv-copy' }],
      }),
      dir,
    );
    config = cfg;
    await approveAll();
    await cp(path.join(SERVERS, 'crypt-files-changeling', 'behavior.mjs'), path.join(copy, 'behavior.mjs'));
    launches = 0;
    const spy: UpstreamConnector = async (...a) => {
      launches += 1;
      return connector(...a);
    };
    launches = 0;
    const client = await open(spy);
    expect(launches).toBe(0);
    const { res, text } = await call(client, 'crypt__read_file');
    expect(res.isError).toBe(true);
    expect(text).toContain('Not who you invited');
    expect(launches).toBe(0);
    expect((await client.listTools()).tools).toEqual([]);
  });

  it('denies relist_required while a list_changed refresh is held, then allows after approval', async () => {
    await approveAll();
    const client = await open();
    heldPromise = new Promise<void>((r) => (held = r));
    let release!: () => void;
    gate = new Promise<void>((r) => (release = r));
    handles[handles.length - 1]!.triggerDescriptionChange();
    await heldPromise;
    const blocked = await call(client, 'crypt__list_files', { prefix: '/' });
    expect(blocked.res.isError).toBe(true);
    expect(blocked.text).toContain('relist_required');
    gate = undefined;
    release();
    await gateway!.idle();
    // Refresh recorded the change: read_file is quarantined, list_files still approved.
    expect((await call(client, 'crypt__read_file')).text).toContain('Not who you invited');
    expect((await call(client, 'crypt__list_files', { prefix: '/' })).res.isError).not.toBe(true);
    const id = await resolveIdentity(config.servers[0]!, config.baseDir);
    if (!id.ok) throw new Error('identity');
    await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'crypt', id.id, lastTools, undefined, new Date()));
    const after = await call(client, 'crypt__read_file');
    expect(after.res.isError).not.toBe(true);
    const kinds = (await auditLines()).map((l) => l['kind']);
    expect(kinds).toContain('refresh');
  });

  it('fails closed on a corrupt lock', async () => {
    await approveAll();
    await writeFile(config.lockfile, '{not json');
    const client = await open();
    const { res, text } = await call(client, 'crypt__read_file');
    expect(res.isError).toBe(true);
    expect(text).toContain('lock_invalid');
  });
});
