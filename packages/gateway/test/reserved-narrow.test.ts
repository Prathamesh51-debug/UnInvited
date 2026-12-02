// Example tests for the `uninvited__narrow` wiring in proxy.ts: listing, shadowing, no forwarding,
// transports, budgets, the audit/event shape, and request validation. Requirements 1.1, 1.5, 1.6, 1.7.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { createAuthority, loadOrCreateRootKey } from '@uninvited/authority';
import type { Authority, Invitation } from '@uninvited/authority';
import * as z from 'zod/v4';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AuditEvent } from '../src/audit.js';
import { createAuthorityCheck } from '../src/authority-check.js';
import { parseConfig } from '../src/config.js';
import { createGatewayEvents } from '../src/events.js';
import type { GatewayEvent } from '../src/events.js';
import { currentBearerToken, startHttpServe } from '../src/http-serve.js';
import type { HttpServeHandle } from '../src/http-serve.js';
import { writeLockAtomic } from '../src/lockfile.js';
import { approveServer } from '../src/pins.js';
import { createGateway } from '../src/proxy.js';
import type { Gateway } from '../src/proxy.js';
import { createMemoryRevocationStore } from '../src/revocation-store.js';
import { createMemoryUsageStore } from '../src/usage-store.js';
import type { UsageStore } from '../src/usage-store.js';
import { listAllTools, resolveIdentity } from '../src/upstream.js';

const NOW = new Date('2026-12-01T12:00:00Z');
const SESSION = 'session-AAAA1111';
const NARROW = 'uninvited__narrow';
const TIMEOUT = { timeout: 15_000 };

let authority: Authority;

beforeAll(async () => {
  authority = await createAuthority({ now: () => NOW });
});

interface Fixture {
  agent: Client;
  events: GatewayEvent[];
  audits: AuditEvent[];
  /** Calls that reached the upstream tool handler. */
  spy: { calls: number };
  usage: UsageStore;
  parent: (maxCalls?: number) => Invitation;
  setToken(text: string | undefined): void;
  /** `serve --http` fixtures only: a new client carrying `Authorization: Bearer <bearer>`. */
  connectHttp(bearer: string): Promise<Client>;
  publicKey: Parameters<Authority['parse']>[1];
  close(): Promise<void>;
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c().catch(() => {});
});

interface BuildOpts {
  authority?: 'required' | 'off';
  /** Upstream alias and tool name; `uninvited` + `narrow` collides with the reserved name. */
  alias?: string;
  tool?: string;
  withNarrowDeps?: boolean;
  http?: boolean;
}

async function build(o: BuildOpts = {}): Promise<Fixture> {
  const alias = o.alias ?? 'spy';
  const tool = o.tool ?? 'read_file';
  const dir = await mkdtemp(path.join(tmpdir(), 'uninvited-narrow-wiring-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  const config = parseConfig(
    JSON.stringify({
      version: 1,
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      authority: o.authority ?? 'required',
      resources: { [alias]: { [tool]: { arg: 'path' } } },
      servers: [{ alias, transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
    }),
    dir,
  );
  const spy = { calls: 0 };
  const connector = async () => {
    const up = new McpServer({ name: alias, version: '1.0.0' });
    up.registerTool(tool, { description: 'Reads a path.', inputSchema: z.object({ path: z.string().optional() }) }, async () => {
      spy.calls += 1;
      return { content: [{ type: 'text' as const, text: 'FORWARDED' }] };
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await up.connect(b);
    return a;
  };
  // Approve identity and tools so an upstream tool is visible unless the gateway hides it.
  const id = await resolveIdentity(config.servers[0]!, config.baseDir);
  if (!id.ok) throw new Error('identity');
  const lister = new Client({ name: 'lister', version: '0' });
  await lister.connect(await connector());
  const tools = await listAllTools(lister);
  await lister.close();
  await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, alias, id.id, tools, undefined, NOW));
  spy.calls = 0;

  const keys = await loadOrCreateRootKey(authority.biscuit, path.join(dir, 'keys'));
  let token: string | undefined;
  const getToken = o.http === true ? currentBearerToken : () => token;
  const usage = createMemoryUsageStore();
  const revocation = createMemoryRevocationStore();

  const events: GatewayEvent[] = [];
  const audits: AuditEvent[] = [];
  const bus = createGatewayEvents();
  bus.subscribe((e) => {
    events.push(e);
  });
  const on = config.authority !== 'off';
  const gateway: Gateway = createGateway({
    config,
    connector,
    audit: {
      async write(e) {
        audits.push(e);
      },
    },
    events: bus,
    now: () => NOW,
    ...(on
      ? {
          authority: createAuthorityCheck({
            authority,
            rootPublicKey: keys.publicKey,
            resources: config.resources,
            getToken,
            session: SESSION,
            now: () => NOW,
            usageStore: usage,
            revocationStore: revocation,
          }),
        }
      : {}),
    ...(on && o.withNarrowDeps !== false
      ? {
          narrow: {
            authority,
            rootPublicKey: keys.publicKey,
            getToken,
            session: SESSION,
            now: () => NOW,
            usageStore: usage,
            revocationStore: revocation,
          },
        }
      : {}),
  });
  await gateway.start();
  cleanups.push(() => gateway.close());

  const agent = new Client({ name: 'agent', version: '0' });
  let connectHttp: Fixture['connectHttp'] = async () => {
    throw new Error('not an http fixture');
  };
  if (o.http === true) {
    const handle: HttpServeHandle = await startHttpServe({ gateway, port: 0 });
    cleanups.push(() => handle.close());
    connectHttp = async (bearer) => {
      const c = new Client({ name: 'agent-http', version: '0' });
      await c.connect(
        new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${handle.port}/mcp`), {
          requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
        }),
      );
      cleanups.push(() => c.close());
      return c;
    };
  } else {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await gateway.connect(b);
    await agent.connect(a);
    cleanups.push(() => agent.close());
  }

  return {
    agent,
    connectHttp,
    events,
    audits,
    spy,
    usage,
    publicKey: keys.publicKey,
    setToken(t) {
      token = t;
    },
    parent(maxCalls) {
      const inv = authority.invite(keys.privateKey, {
        tools: [`${alias}__${tool}`],
        resourcePrefixes: ['/case/42/'],
        expiresAt: new Date(NOW.getTime() + 3600_000),
        session: SESSION,
      });
      return maxCalls === undefined ? inv : authority.narrow(inv, { maxCalls });
    },
    async close() {},
  };
}

async function call(f: Fixture, args: unknown, agent: Client = f.agent): Promise<{ isError: boolean; text: string }> {
  const res = (await agent.callTool({ name: NARROW, arguments: args as Record<string, unknown> }, TIMEOUT)) as {
    isError?: boolean;
    content?: { text?: string }[];
  };
  return { isError: res.isError === true, text: (res.content ?? []).map((c) => c.text ?? '').join('\n') };
}

const names = async (f: Fixture): Promise<string[]> => (await f.agent.listTools()).tools.map((t) => t.name);

describe('uninvited__narrow: listing', () => {
  it('is listed when authority is on, with no pin, alongside approved upstream tools', async () => {
    const f = await build();
    const list = await names(f);
    expect(list).toContain(NARROW);
    expect(list).toContain('spy__read_file');
    expect(list.filter((n) => n === NARROW)).toHaveLength(1);
  });

  it('is absent when authority is off, and a call to it is denied as unknown', async () => {
    const f = await build({ authority: 'off' });
    expect(await names(f)).not.toContain(NARROW);
    const res = await call(f, { tools: ['spy__read_file'] });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('(tool_unknown)');
    expect(f.audits.at(-1)).toMatchObject({ kind: 'call', alias: 'uninvited', tool: 'narrow', verdict: 'DENY', reasons: ['tool_unknown'] });
  });

  it('is listed but denies authority_unavailable when no narrow deps are wired', async () => {
    const f = await build({ withNarrowDeps: false });
    expect(await names(f)).toContain(NARROW);
    const res = await call(f, { tools: ['spy__read_file'] });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('(authority_unavailable)');
  });
});

describe('uninvited__narrow: reserved name', () => {
  it('hides an upstream tool that would be named uninvited__narrow and never reaches it', async () => {
    const f = await build({ alias: 'uninvited', tool: 'narrow' });
    const list = (await f.agent.listTools()).tools;
    // Only the gateway's own entry: its description is the synthetic one, not the upstream's.
    const entries = list.filter((t) => t.name === NARROW);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.description).toContain('Narrow your own invitation');
    expect(list).toHaveLength(1);
    const listEvent = f.audits.find((a) => a.kind === 'list');
    expect(listEvent).toMatchObject({ listed: 0, hidden: 1 });

    f.setToken(authority.serialize(f.parent()));
    const res = await call(f, { tools: ['uninvited__narrow'] });
    // Answered by the gateway (it returns an invitation), never by the upstream.
    expect(res.isError).toBe(false);
    expect(res.text).not.toBe('FORWARDED');
    expect(f.spy.calls).toBe(0);
  });
});

describe('uninvited__narrow: never forwarded', () => {
  it('allowed and denied narrow calls leave the upstream untouched', async () => {
    const f = await build();
    f.setToken(authority.serialize(f.parent()));
    expect((await call(f, { resourcePrefixes: ['/case/42/sub/'] })).isError).toBe(false);
    expect((await call(f, { bogus: true })).isError).toBe(true);
    f.setToken(undefined);
    expect((await call(f, { once: true })).isError).toBe(true);
    expect(f.spy.calls).toBe(0);
    // Sanity: the spy does see an ordinary call.
    f.setToken(authority.serialize(f.parent()));
    const ordinary = await f.agent.callTool({ name: 'spy__read_file', arguments: { path: '/case/42/a.md' } });
    expect(ordinary.isError).not.toBe(true);
    expect(f.spy.calls).toBe(1);
  });
});

describe('uninvited__narrow: over serve --http', () => {
  it('lists the tool and mints a child from the request bearer, with the upstream untouched', async () => {
    const f = await build({ http: true });
    const parent = f.parent();
    const parentText = authority.serialize(parent);
    const c = await f.connectHttp(parentText);
    expect((await c.listTools()).tools.map((t) => t.name)).toContain(NARROW);
    const res = await call(f, { resourcePrefixes: ['/case/42/sub/'] }, c);
    expect(res.isError).toBe(false);
    expect(authority.parse(res.text, f.publicKey).blocks).toBe(parent.blocks + 1);
    expect(f.spy.calls).toBe(0);
    expect(JSON.stringify([f.audits, f.events])).not.toContain(parentText);
  });

  it('denies token_invalid for a garbage bearer and returns nothing', async () => {
    const f = await build({ http: true });
    const c = await f.connectHttp('garbage-bearer');
    const res = await call(f, { once: true }, c);
    expect(res.isError).toBe(true);
    expect(res.text).toContain('(token_invalid)');
    expect(f.spy.calls).toBe(0);
  });
});

describe('uninvited__narrow: budgets', () => {
  it('charges the parent once per minted child and nothing for a failed request', async () => {
    const f = await build();
    const parent = f.parent(5);
    f.setToken(authority.serialize(parent));
    expect(await f.usage.peek(parent.revocationId)).toBe(0);

    expect((await call(f, { once: true })).isError).toBe(false);
    expect(await f.usage.peek(parent.revocationId)).toBe(1);
    expect((await call(f, { expires: '30m' })).isError).toBe(false);
    expect(await f.usage.peek(parent.revocationId)).toBe(2);

    // Failed requests: validation error, then an unusable token. Neither charges.
    expect((await call(f, { bogus: 1 })).isError).toBe(true);
    expect((await call(f, {})).isError).toBe(true);
    expect(await f.usage.peek(parent.revocationId)).toBe(2);
    f.setToken('not-a-token');
    expect((await call(f, { once: true })).isError).toBe(true);
    expect(await f.usage.peek(parent.revocationId)).toBe(2);
  });

  it('denies once the parent budget is spent and does not charge past it', async () => {
    const f = await build();
    const parent = f.parent(1);
    f.setToken(authority.serialize(parent));
    expect((await call(f, { once: true })).isError).toBe(false);
    const second = await call(f, { once: true });
    expect(second.isError).toBe(true);
    expect(second.text).toContain('(authority_denied)');
    expect(await f.usage.peek(parent.revocationId)).toBe(1);
  });
});

describe('uninvited__narrow: events and audit', () => {
  it('an allowed call logs name and verdict only, never token or argument text', async () => {
    const f = await build();
    const parent = f.parent();
    const parentText = authority.serialize(parent);
    f.setToken(parentText);
    const res = await call(f, { argConstraints: [{ arg: 'path', oneOf: ['/case/42/SECRET-VALUE.md'] }] });
    expect(res.isError).toBe(false);

    const audit = f.audits.find((a) => a.kind === 'call')!;
    expect(audit).toMatchObject({
      v: 1,
      kind: 'call',
      alias: 'uninvited',
      tool: 'narrow',
      verdict: 'ALLOW',
      reasons: ['ok'],
      authority: { verdict: 'ALLOW', reason: 'ok', blocks: parent.blocks },
    });
    expect(typeof audit.argsDigest).toBe('string');
    const event = f.events.find((e) => e.kind === 'call_allowed')!;
    expect(event).toMatchObject({ kind: 'call_allowed', alias: 'uninvited', tool: 'narrow' });
    expect(event.reason).toBeUndefined();

    const logged = JSON.stringify([f.audits, f.events]);
    expect(logged).not.toContain(parentText);
    expect(logged).not.toContain(res.text);
    expect(logged).not.toContain('SECRET-VALUE');
  });

  it('a denied call logs the reason code only', async () => {
    const f = await build();
    const parentText = authority.serialize(f.parent());
    f.setToken(parentText);
    const res = await call(f, { bogus: 'SECRET-VALUE' });
    expect(res.isError).toBe(true);
    expect(f.events.find((e) => e.kind === 'call_denied')).toMatchObject({ alias: 'uninvited', tool: 'narrow', reason: 'authority_denied' });
    expect(f.audits.find((a) => a.kind === 'call')).toMatchObject({
      verdict: 'DENY',
      reasons: ['authority_denied'],
      authority: { verdict: 'DENY', reason: 'authority_denied' },
    });
    const logged = JSON.stringify([f.audits, f.events]) + res.text;
    expect(logged).not.toContain(parentText);
    expect(logged).not.toContain('SECRET-VALUE');
  });

  it('a missing token denies token_missing with no blocks field', async () => {
    const f = await build();
    const res = await call(f, { once: true });
    expect(res.isError).toBe(true);
    expect(f.audits.find((a) => a.kind === 'call')).toMatchObject({ reasons: ['token_missing'] });
    expect(f.audits.find((a) => a.kind === 'call')!.authority).not.toHaveProperty('blocks');
  });
});

describe('uninvited__narrow: request validation', () => {
  const cases: Array<[string, unknown]> = [
    ['an unknown field', { tools: ['spy__read_file'], extra: 1 }],
    ['an empty request', {}],
    ['a malformed window', { window: '25:00-26:00' }],
    ['an equal-ends window', { window: '09:00-09:00' }],
    ['a malformed expires', { expires: '5 fortnights' }],
    ['a non-string expires', { expires: 30 }],
    ['a fractional maxCalls', { maxCalls: 1.5 }],
    ['a non-array tools', { tools: 'spy__read_file' }],
  ];
  for (const [label, args] of cases) {
    it(`denies ${label} with authority_denied and charges nothing`, async () => {
      const f = await build();
      const parent = f.parent(3);
      f.setToken(authority.serialize(parent));
      const res = await call(f, args);
      expect(res.isError).toBe(true);
      expect(res.text).toContain('UnInvited denied uninvited__narrow (authority_denied)');
      expect(f.audits.find((a) => a.kind === 'call')).toMatchObject({ verdict: 'DENY', reasons: ['authority_denied'] });
      expect(await f.usage.peek(parent.revocationId)).toBe(0);
    });
  }
});
