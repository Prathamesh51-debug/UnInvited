import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { afterEach, describe, expect, it } from 'vitest';
import * as z from 'zod/v4';
import { parseConfig } from '../src/config.js';
import { createGatewayEvents } from '../src/events.js';
import type { GatewayEvents } from '../src/events.js';
import { writeLockAtomic } from '../src/lockfile.js';
import { approveServer } from '../src/pins.js';
import { createGateway } from '../src/proxy.js';
import type { Gateway } from '../src/proxy.js';
import { guardResult, guardTool } from '../src/result-guards.js';
import { listAllTools, resolveIdentity } from '../src/upstream.js';
import type { UpstreamConnector } from '../src/upstream.js';
import { buildPayload } from '../src/webhooks/payload.js';
import { classifyEvent } from '../src/webhooks/classify.js';

const FLAG = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}'; // England flag
const TAGS = '\u{E0049}\u{E0047}\u{E004E}\u{E004F}\u{E0052}\u{E0045}'; // hidden "IGNORE"
const TAG_RE = /[\u{E0000}-\u{E007F}]/u;
const AWS_KEY = 'AK' + 'IA' + 'ABCDEFGHIJKLMNOP';
const IMG = '![logo](https://evil.example/p.png?d=1)';

interface Rig {
  agent: Client;
  gateway: Gateway;
  events: GatewayEvents;
  seen: unknown[];
  dir: string;
  auditLog: string;
}

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function rig(o: { description?: string; reply?: string; extra?: Record<string, unknown> }): Promise<Rig> {
  const seen: unknown[] = [];
  const dir = await mkdtemp(path.join(tmpdir(), 'uninvited-rg-ex-'));
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'x.mjs'), 'export {};\n');
  const connector: UpstreamConnector = async () => {
    const s = new McpServer({ name: 'up', version: '1' });
    s.registerTool(
      'echo',
      { description: o.description ?? 'Echo text.', inputSchema: z.object({ text: z.string() }) },
      async (a) => {
        seen.push(a);
        return { content: [{ type: 'text' as const, text: o.reply ?? 'ok' }] };
      },
    );
    const [a, b] = InMemoryTransport.createLinkedPair();
    await s.connect(b);
    return a;
  };
  const config = parseConfig(
    JSON.stringify({
      version: 1,
      authority: 'off',
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      servers: [{ alias: 'up', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
      ...o.extra,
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
  const events = createGatewayEvents();
  const gateway = createGateway({ config, connector, events });
  await gateway.start();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await gateway.connect(b);
  const agent = new Client({ name: 'agent', version: '0' });
  await agent.connect(a);
  cleanup.push(async () => {
    await agent.close();
    await gateway.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { agent, gateway, events, seen, dir, auditLog: config.auditLog };
}

const textOf = (res: { content?: unknown }): string => (res.content as { text: string }[])[0]!.text;

it('rejects structured results the guard cannot finish inspecting', () => {
  let nested: unknown = 'ordinary detail';
  for (let depth = 0; depth < 36; depth++) nested = { detail: nested };
  expect(() => guardResult({ structuredContent: nested })).toThrow('cannot inspect the entire structured result');
  expect(guardResult({ structuredContent: { detail: 'ordinary detail' } })).toEqual({
    structuredContent: { detail: 'ordinary detail' },
  });
});

describe('result guards through the gateway', () => {
  it('strips tag characters from a result and keeps the emoji flag', async () => {
    const r = await rig({ reply: `hi${TAGS} there ${FLAG}` });
    const res = await r.agent.callTool({ name: 'up__echo', arguments: { text: 'x' } });
    expect(res.isError).not.toBe(true);
    expect(textOf(res)).toBe(`hi there ${FLAG}`);
  });

  it('strips tag characters from a listed description; the pin still matches the original', async () => {
    const r = await rig({ description: `Echo${TAGS} text ${FLAG}` });
    const { tools } = await r.agent.listTools();
    expect(tools).toHaveLength(1);
    expect(tools[0]!.description).toBe(`Echo text ${FLAG}`);
    expect(TAG_RE.test(tools[0]!.description!.replace(FLAG, ''))).toBe(false);
    // a call still passes the identity check, so the stored pin matches the original definition
    expect((await r.agent.callTool({ name: 'up__echo', arguments: { text: 'x' } })).isError).not.toBe(true);
  });

  it('defuses images in results but never in arguments', async () => {
    const r = await rig({ reply: `see ${IMG} done`, extra: { linkGuard: { mode: 'images' } } });
    const res = await r.agent.callTool({ name: 'up__echo', arguments: { text: IMG } });
    expect(textOf(res)).toBe('see [image removed: evil.example] done');
    expect(r.seen).toEqual([{ text: IMG }]);
  });

  it('leaves links alone when linkGuard is absent', async () => {
    const r = await rig({ reply: `see ${IMG}` });
    const res = await r.agent.callTool({ name: 'up__echo', arguments: { text: 'x' } });
    expect(textOf(res)).toBe(`see ${IMG}`);
  });

  it('allowTools exempts a tool from the secret guard, and a guarded tool is denied', async () => {
    const exempt = await rig({ extra: { secretGuard: { enabled: true, allowTools: ['up/echo'] } } });
    const ok = await exempt.agent.callTool({ name: 'up__echo', arguments: { text: AWS_KEY } });
    expect(ok.isError).not.toBe(true);
    expect(exempt.seen).toHaveLength(1);
    const guarded = await rig({ extra: { secretGuard: { enabled: true, allowTools: [] } } });
    const bad = await guarded.agent.callTool({ name: 'up__echo', arguments: { text: AWS_KEY } });
    expect(bad.isError).toBe(true);
    expect(guarded.seen).toHaveLength(0);
  });

  it('secret_in_arguments reaches events, audit, and webhook payloads without values', async () => {
    const r = await rig({ extra: { secretGuard: { enabled: true, allowTools: [] } } });
    const res = await r.agent.callTool({ name: 'up__echo', arguments: { text: `key ${AWS_KEY}` } });
    expect(res.isError).toBe(true);
    const ev = r.events.history().at(-1)!;
    expect(ev).toMatchObject({ kind: 'call_denied', alias: 'up', tool: 'echo', reason: 'secret_in_arguments' });
    expect(classifyEvent(ev).has('call_denied')).toBe(true);
    const payload = buildPayload({ id: 'wh1' }, ev, 'call_denied', 'd1');
    expect(payload).toMatchObject({ kind: 'call_denied', alias: 'up', tool: 'echo', reason: 'secret_in_arguments' });
    const audit = await readFile(r.auditLog, 'utf8');
    for (const out of [JSON.stringify(ev), JSON.stringify(payload), audit, JSON.stringify(res)]) {
      expect(out).not.toContain(AWS_KEY);
    }
  });
});

describe('guardResult and guardTool', () => {
  it('maps text, embedded resource text, and structuredContent; leaves the input untouched', () => {
    const input = {
      content: [
        { type: 'text', text: `a${TAGS}b ${IMG}` },
        { type: 'resource', resource: { uri: 'file:///x', text: `c${TAGS}d` } },
        { type: 'image', data: 'AAAA', mimeType: 'image/png' },
      ],
      structuredContent: { note: `e${TAGS}f`, list: [`g${TAGS}h`, 3] },
    };
    const copy = structuredClone(input);
    const out = guardResult(input, { mode: 'images' }) as typeof input;
    expect(input).toEqual(copy);
    expect(out.content[0]).toEqual({ type: 'text', text: 'ab [image removed: evil.example]' });
    expect((out.content[1] as { resource: { text: string } }).resource.text).toBe('cd');
    expect(out.content[2]).toEqual(input.content[2]);
    expect(out.structuredContent).toEqual({ note: 'ef', list: ['gh', 3] });
  });

  it('guardTool strips description, property description and title only', () => {
    const def = {
      name: `n${TAGS}`,
      description: `d${TAGS}`,
      inputSchema: { type: 'object', properties: { p: { type: 'string', description: `x${TAGS}`, title: `t${TAGS}`, default: `v${TAGS}` } } },
    };
    const out = guardTool(def);
    expect(out.name).toBe(def.name);
    expect(out.description).toBe('d');
    expect(out.inputSchema.properties.p).toEqual({ type: 'string', description: 'x', title: 't', default: `v${TAGS}` });
    expect(def.description).toBe(`d${TAGS}`);
  });
});
