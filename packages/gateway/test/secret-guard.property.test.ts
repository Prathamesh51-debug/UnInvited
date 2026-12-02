import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as z from 'zod/v4';
import { parseConfig } from '../src/config.js';
import type { GatewayConfig } from '../src/config.js';
import { createGatewayEvents } from '../src/events.js';
import type { GatewayEvents } from '../src/events.js';
import { writeLockAtomic } from '../src/lockfile.js';
import { approveServer } from '../src/pins.js';
import { createGateway } from '../src/proxy.js';
import type { Gateway } from '../src/proxy.js';
import { listAllTools, resolveIdentity } from '../src/upstream.js';
import type { UpstreamConnector } from '../src/upstream.js';

// Secret-shaped values are built at run time from parts so no scanner rule matches this file.
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('');
const alnum = (n: number): fc.Arbitrary<string> => fc.array(fc.constantFrom(...ALNUM), { minLength: n, maxLength: n }).map((a) => a.join(''));
const lower = fc.stringMatching(/^zq[a-z]{8,14}$/);

const secretArb: fc.Arbitrary<string> = fc.oneof(
  alnum(16).map((b) => 'AK' + 'IA' + b),
  alnum(36).map((b) => 'gh' + 'p_' + b),
  alnum(30).map((b) => 'x' + 'oxb-' + b),
  alnum(30).map((b) => 's' + 'k-' + b),
  lower.map((b) => '-----' + 'BEGIN' + ' RSA PRIVATE KEY-----\n' + b + '\n-----' + 'END' + ' RSA PRIVATE KEY-----'),
);

let dir: string;
let config: GatewayConfig;
let gateway: Gateway;
let agent: Client;
let events: GatewayEvents;
let forwarded: unknown[];

const connector: UpstreamConnector = async () => {
  const s = new McpServer({ name: 'up', version: '1' });
  s.registerTool('echo', { description: 'Echo text.', inputSchema: z.object({ text: z.string() }) }, async (a) => {
    forwarded.push(a);
    return { content: [{ type: 'text' as const, text: 'ok' }] };
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await s.connect(b);
  return a;
};

beforeAll(async () => {
  forwarded = [];
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-secret-guard-'));
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'x.mjs'), 'export {};\n');
  config = parseConfig(
    JSON.stringify({
      version: 1,
      authority: 'off',
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      servers: [{ alias: 'up', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
      secretGuard: { enabled: true, allowTools: [] },
    }),
    dir,
  );
  const id = await resolveIdentity(config.servers[0]!, config.baseDir);
  if (!id.ok) throw new Error('identity');
  const c = new Client({ name: 't', version: '0' });
  await c.connect(await connector(config.servers[0]!, dir));
  const tools = await listAllTools(c);
  await c.close();
  await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'up', id.id, tools, undefined, new Date()));
  events = createGatewayEvents();
  gateway = createGateway({ config, connector, events });
  await gateway.start();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await gateway.connect(b);
  agent = new Client({ name: 'agent', version: '0' });
  await agent.connect(a);
});

afterAll(async () => {
  await agent?.close();
  await gateway?.close();
  await rm(dir, { recursive: true, force: true });
});

describe('secret guard', () => {
  // Feature: response-guards, Property 8: A call with a secret is denied before forwarding and leaks nothing
  it('Property 8: A call with a secret is denied before forwarding and leaks nothing', async () => {
    // Validates: Requirements 2.16, 5.4, 5.5, 5.6, 13.8
    await fc.assert(
      fc.asyncProperty(secretArb, lower, lower, fc.boolean(), async (secret, before, after, nested) => {
        const text = `${before} ${secret} ${after}`;
        const args = nested ? { text, extra: { deep: [secret] } } : { text };
        const beforeCount = forwarded.length;
        const eventsBefore = events.history().length;
        const res = await agent.callTool({ name: 'up__echo', arguments: args });
        expect(res.isError).toBe(true);
        expect(forwarded.length).toBe(beforeCount);
        const audit = await readFile(config.auditLog, 'utf8');
        const lastLine = audit.trim().split('\n').pop()!;
        expect(JSON.parse(lastLine)).toMatchObject({ kind: 'call', verdict: 'DENY', reasons: ['secret_in_arguments'] });
        const newEvents = events.history().slice(eventsBefore);
        expect(newEvents).toHaveLength(1);
        expect(newEvents[0]).toMatchObject({ kind: 'call_denied', reason: 'secret_in_arguments' });
        const out = JSON.stringify([res, audit, newEvents]);
        for (const leak of [secret, text, before, after]) expect(out).not.toContain(leak);
        // JSON-escaped form of a multi-line secret must not appear either
        expect(out).not.toContain(JSON.stringify(secret).slice(1, -1));
      }),
    );
  }, 120_000);

  it('a clean call is forwarded', async () => {
    const before = forwarded.length;
    const res = await agent.callTool({ name: 'up__echo', arguments: { text: 'hello world' } });
    expect(res.isError).not.toBe(true);
    expect(forwarded.length).toBe(before + 1);
  });
});
