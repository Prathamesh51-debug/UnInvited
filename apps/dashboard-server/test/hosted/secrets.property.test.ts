import { createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createAuthority } from '@uninvited/authority';
import { createMemoryWorkspaceStore, deriveSubkeys } from '@uninvited/gateway/hosted';
import type { Subkeys, WorkspaceStore } from '@uninvited/gateway/hosted';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadServerConfig } from '../../src/config.js';
import type { ServerConfig } from '../../src/config.js';
import { createDemoUpstream } from '../../src/hosted/demo.js';
import { startHarness } from '../helpers.js';
import type { Harness } from '../helpers.js';

// Feature: hosted-mode, Property 6: No secret ever leaves the one-time response

// The tests never reach the internet: DNS answers with one fixed public address, and the pinned
// HTTPS request is replaced by a request that fails at once with a connection error.
vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>();
  const lookup = async (): Promise<Array<{ address: string; family: number }>> => [{ address: '93.184.216.34', family: 4 }];
  return { ...actual, lookup, default: { ...actual, lookup } };
});
vi.mock('node:https', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:https')>();
  const { EventEmitter } = await import('node:events');
  const fake = (): unknown => {
    const req = new EventEmitter() as InstanceType<typeof EventEmitter> & Record<string, unknown>;
    req['setTimeout'] = () => req;
    req['destroy'] = () => req;
    req['write'] = () => true;
    req['end'] = () => {
      setImmediate(() => req.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })));
    };
    return req;
  };
  return { ...actual, request: fake, default: { ...actual, request: fake } };
});

const MASTER_BYTES = randomBytes(32);
const MASTER = MASTER_BYTES.toString('base64');
const URL_CANARY = 'URLCANARY0c88e2a9';
const HEADER_VALUES = ['Bearer HDRCANARY91d4b6e3', 'HDRCANARYkey7701ab'] as const;
const BODY_CANARY = 'BODYCANARY7f3a91c2';
const PATH_CANARY = 'PATHCANARY5be0d417';

interface Entry {
  label: string;
  text: string;
  /** Names of forbidden values this entry may legitimately hold (its own creation or rotation response). */
  exempt: Set<string>;
}
interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
}
interface Ws {
  id: string;
  key: string;
  aliases: Map<string, string | undefined>;
  tokens: Map<string, string>;
}
interface Run {
  entries: Entry[];
  wss: Ws[];
}

const forbidden = new Map<string, string>();
const everything: Entry[] = [];
const counts = { workspaceKeys: 0, rotations: 0, tokens: 0, narrowed: 0, headersStored: 0, rootKeys: 0, mcpAllowed: 0 };
const rootKeysSeen = new Set<string>();
let counter = 0;

let dir: string;
let harness: Harness;
let store: WorkspaceStore;
let config: ServerConfig;
let base: string;
let captured: string[] = [];

function addForms(prefix: string, bytes: Buffer): void {
  forbidden.set(`${prefix} (hex)`, bytes.toString('hex'));
  forbidden.set(`${prefix} (upper hex)`, bytes.toString('hex').toUpperCase());
  forbidden.set(`${prefix} (base64)`, bytes.toString('base64'));
  forbidden.set(`${prefix} (base64url)`, bytes.toString('base64url'));
}

/** Independent opener for the `v1.<nonce>.<ciphertext>.<tag>` envelope (AES-256-GCM, AAD `purpose|id|label`). */
function open(keys: Subkeys, ctx: { purpose: string; workspaceId: string; label?: string }, envelope: string): string {
  const [v, n, c, t] = envelope.split('.');
  if (v !== 'v1' || n === undefined || c === undefined || t === undefined) throw new Error('bad envelope');
  const d = createDecipheriv('aes-256-gcm', keys.enc, Buffer.from(n, 'base64url'), { authTagLength: 16 });
  d.setAAD(Buffer.from(`${ctx.purpose}|${ctx.workspaceId}|${ctx.label ?? ''}`, 'utf8'));
  d.setAuthTag(Buffer.from(t, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(c, 'base64url')), d.final()]).toString('utf8');
}

function raw(
  port: number,
  method: string,
  p: string,
  opts: { headers?: Record<string, string>; body?: string; readMs?: number } = {},
): Promise<Reply> {
  return new Promise((resolve) => {
    const headers: Record<string, string> = { Host: `127.0.0.1:${port}`, ...opts.headers };
    if (opts.body !== undefined) headers['Content-Length'] = String(Buffer.byteLength(opts.body));
    const chunks: Buffer[] = [];
    let status = 0;
    let hdrs: Reply['headers'] = {};
    let settled = false;
    const done = (): void => {
      if (settled) return;
      settled = true;
      resolve({ status, headers: hdrs, text: Buffer.concat(chunks).toString('utf8') });
    };
    const req = request({ host: '127.0.0.1', port, method, path: p, headers, agent: false }, (res) => {
      status = res.statusCode ?? 0;
      hdrs = res.headers;
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', done);
      res.on('close', done);
      res.on('error', done);
      if (opts.readMs !== undefined) {
        setTimeout(() => {
          done();
          req.destroy();
        }, opts.readMs).unref();
      }
    });
    // A server may answer 413 and close while the body is still being written.
    req.on('error', done);
    req.end(opts.body);
  });
}

const JSON_H = { 'Content-Type': 'application/json' };

async function call(
  run: Run,
  label: string,
  method: string,
  p: string,
  o: { auth?: string | null; body?: unknown; rawBody?: string; headers?: Record<string, string>; readMs?: number } = {},
): Promise<{ reply: Reply; entry: Entry }> {
  const headers: Record<string, string> = { ...(o.body !== undefined || o.rawBody !== undefined ? JSON_H : {}), ...o.headers };
  if (o.auth !== undefined && o.auth !== null) headers['Authorization'] = `Bearer ${o.auth}`;
  const body = o.rawBody ?? (o.body === undefined ? undefined : JSON.stringify(o.body));
  const reply = await raw(harness.port, method, p, {
    headers,
    ...(body === undefined ? {} : { body }),
    ...(o.readMs === undefined ? {} : { readMs: o.readMs }),
  });
  const entry: Entry = { label, text: `${reply.status}\n${JSON.stringify(reply.headers)}\n${reply.text}`, exempt: new Set() };
  run.entries.push(entry);
  return { reply, entry };
}

const api = (run: Run, ws: Ws, label: string, method: string, p: string, o: { body?: unknown; auth?: string | null; headers?: Record<string, string>; rawBody?: string; readMs?: number } = {}) =>
  call(run, label, method, p, { ...o, auth: o.auth === undefined ? ws.key : o.auth });

function registerKey(entry: Entry, key: string): void {
  const n = counter++;
  const secret = key.split('.')[2] as string;
  forbidden.set(`workspace key secret#${n}`, secret);
  forbidden.set(`workspace key#${n}`, key);
  entry.exempt.add(`workspace key secret#${n}`);
  entry.exempt.add(`workspace key#${n}`);
  counts.workspaceKeys++;
}

function registerToken(entry: Entry, token: string): void {
  const n = counter++;
  forbidden.set(`invitation token#${n}`, token);
  forbidden.set(`invitation token tail#${n}`, token.slice(-40));
  entry.exempt.add(`invitation token#${n}`);
  entry.exempt.add(`invitation token tail#${n}`);
  counts.tokens++;
}

async function newWs(run: Run): Promise<Ws> {
  const { reply, entry } = await call(run, 'POST /api/workspaces', 'POST', '/api/workspaces', { body: {} });
  expect(reply.status).toBe(201);
  const j = JSON.parse(reply.text) as { id: string; key: string };
  registerKey(entry, j.key);
  const ws: Ws = { id: j.id, key: j.key, aliases: new Map(), tokens: new Map() };
  run.wss.push(ws);
  return ws;
}

/** Registers every secret the store holds for a workspace: the root private key in all forms. */
async function registerStored(ws: Ws): Promise<void> {
  const rec = await store.find(ws.id);
  if (rec === undefined) return;
  const text = open(config.hosted!.keys, { purpose: 'rootkey', workspaceId: ws.id }, rec.sealedRootKey);
  const trimmed = text.trim();
  const hex = trimmed.slice(trimmed.lastIndexOf('/') + 1);
  expect(hex).toMatch(/^[0-9a-f]{32,}$/i);
  const bytes = Buffer.from(hex, 'hex');
  const n = ws.id;
  forbidden.set(`root key text ${n}`, trimmed);
  forbidden.set(`root key hex ${n}`, hex);
  forbidden.set(`root key upper hex ${n}`, hex.toUpperCase());
  forbidden.set(`root key base64 ${n}`, bytes.toString('base64'));
  forbidden.set(`root key base64url ${n}`, bytes.toString('base64url'));
  forbidden.set(`root key text base64 ${n}`, Buffer.from(trimmed).toString('base64'));
  if (!rootKeysSeen.has(ws.id)) {
    rootKeysSeen.add(ws.id);
    counts.rootKeys++;
  }
  // Sealed header values: confirm the literal really went into the store before checking that it never comes out.
  const cfg = await store.scope(ws.id).config.load();
  for (const s of cfg.servers) {
    for (const [name, sealed] of Object.entries(s.headers)) {
      const value = open(config.hosted!.keys, { purpose: 'hdr', workspaceId: ws.id, label: `${s.alias}|${name}` }, sealed);
      if ((HEADER_VALUES as readonly string[]).includes(value)) counts.headersStored++;
    }
  }
}

function findLeak(entries: readonly Entry[]): string | undefined {
  for (const e of entries) {
    for (const [name, value] of forbidden) {
      if (e.exempt.has(name)) continue;
      if (e.text.includes(value)) return `${e.label} contains ${name}`;
    }
  }
  return undefined;
}

type Op =
  | { t: 'create' }
  | { t: 'info'; w: number }
  | { t: 'rotate'; w: number }
  | { t: 'addDemo'; w: number; alias: 'demo' | 'demo2' }
  | { t: 'addStub'; w: number; alias: string; url: number; hdr: number }
  | { t: 'removeServer'; w: number; alias: string }
  | { t: 'approve'; w: number }
  | { t: 'map'; w: number; arg: string }
  | { t: 'changeling'; w: number; changed: boolean }
  | { t: 'invite'; w: number; tools: string[]; expires: string; maxCalls?: number; once?: boolean }
  | { t: 'narrow'; w: number; pick: number; unknown: boolean; withToken: boolean; garbage: boolean }
  | { t: 'revoke'; w: number; pick: number; unknown: boolean }
  | { t: 'mcp'; w: number; target: 'own' | 'other' | 'unknown'; token: 'own' | 'any' | 'garbage' | 'none'; path: number; list: boolean }
  | { t: 'read'; w: number; path: number }
  | { t: 'stream'; w: number; kind: 'events' | 'live' }
  | {
      t: 'bad';
      w: number;
      kind: 'wrongKey' | 'otherWsKey' | 'garbageKey' | 'noKey' | 'oversize' | 'oversizeMcp' | 'badHost' | 'badOrigin' | 'secretInPath' | 'unknownPath' | 'wrongType' | 'badJson' | 'oldKey';
    };

const alias = fc.constantFrom('demo', 'demo2', 'stub', 'stub2', 'a');
const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 2, arbitrary: fc.constant({ t: 'create' as const }) },
  { weight: 3, arbitrary: fc.record({ t: fc.constant('info' as const), w: fc.nat(3) }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('rotate' as const), w: fc.nat(3) }) },
  { weight: 3, arbitrary: fc.record({ t: fc.constant('addDemo' as const), w: fc.nat(3), alias: fc.constantFrom('demo' as const, 'demo2' as const) }) },
  { weight: 4, arbitrary: fc.record({ t: fc.constant('addStub' as const), w: fc.nat(3), alias, url: fc.nat(5), hdr: fc.nat(3) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('removeServer' as const), w: fc.nat(3), alias }) },
  { weight: 3, arbitrary: fc.record({ t: fc.constant('approve' as const), w: fc.nat(3) }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('map' as const), w: fc.nat(3), arg: fc.constantFrom('path', 'bad arg', '') }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('changeling' as const), w: fc.nat(3), changed: fc.boolean() }) },
  {
    weight: 5,
    arbitrary: fc.record(
      {
        t: fc.constant('invite' as const),
        w: fc.nat(3),
        tools: fc.array(fc.constantFrom('demo__read_file', 'demo__list_files', 'x__y'), { maxLength: 3 }),
        expires: fc.constantFrom('1h', '30m', '1d', 'bogus', ''),
        maxCalls: fc.integer({ min: -2, max: 50 }),
        once: fc.boolean(),
      },
      { requiredKeys: ['t', 'w', 'tools', 'expires'] },
    ),
  },
  { weight: 3, arbitrary: fc.record({ t: fc.constant('narrow' as const), w: fc.nat(3), pick: fc.nat(10), unknown: fc.boolean(), withToken: fc.boolean(), garbage: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('revoke' as const), w: fc.nat(3), pick: fc.nat(10), unknown: fc.boolean() }) },
  {
    weight: 4,
    arbitrary: fc.record({
      t: fc.constant('mcp' as const),
      w: fc.nat(3),
      target: fc.constantFrom('own' as const, 'own' as const, 'other' as const, 'unknown' as const),
      token: fc.constantFrom('own' as const, 'own' as const, 'any' as const, 'garbage' as const, 'none' as const),
      path: fc.nat(3),
      list: fc.boolean(),
    }),
  },
  { weight: 3, arbitrary: fc.record({ t: fc.constant('read' as const), w: fc.nat(3), path: fc.nat(11) }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('stream' as const), w: fc.nat(3), kind: fc.constantFrom('events' as const, 'live' as const) }) },
  {
    weight: 4,
    arbitrary: fc.record({
      t: fc.constant('bad' as const),
      w: fc.nat(3),
      kind: fc.constantFrom(
        'wrongKey' as const,
        'otherWsKey' as const,
        'garbageKey' as const,
        'noKey' as const,
        'oversize' as const,
        'oversizeMcp' as const,
        'badHost' as const,
        'badOrigin' as const,
        'secretInPath' as const,
        'unknownPath' as const,
        'wrongType' as const,
        'badJson' as const,
        'oldKey' as const,
      ),
    }),
  },
);

const STUB_URLS = [
  'https://stub-a.example.com/mcp',
  'https://stub-b.example.com:8443/mcp',
  `https://user:${URL_CANARY}@stub-c.example.com/mcp`,
  'http://stub-d.example.com/mcp',
  'https://127.0.0.1/mcp',
  'not a url',
];
const STUB_HEADERS: Array<Record<string, string> | undefined> = [
  undefined,
  { Authorization: HEADER_VALUES[0] },
  { 'X-Api-Key': HEADER_VALUES[1] },
  { Authorization: HEADER_VALUES[0], 'X-Api-Key': HEADER_VALUES[1] },
];
const READS = [
  '/api/ws/info',
  '/api/ws/servers',
  '/api/ws/invitations',
  '/api/ws/usage',
  '/api/ws/connect',
  '/api/ws/audit',
  '/api/ws/servers/demo/tools',
  '/api/ws/servers/stub/tools',
  '/api/ws/servers/demo/resources',
  '/api/ws/servers/stub/resources',
  '/api/ws/live/source',
  '/api/hosted/status',
];
const MCP_PATHS = ['/case/42/notes.md', '/hr/salaries.csv', '/case/42/../../hr/x', '/case/42/notes/a.md'];

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    t.unref();
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

async function mcpOp(run: Run, ws: Ws, op: Extract<Op, { t: 'mcp' }>): Promise<void> {
  const others = run.wss.filter((w) => w !== ws);
  const targetId = op.target === 'own' ? ws.id : op.target === 'other' ? (others[0]?.id ?? ws.id) : 'A'.repeat(16);
  const all = run.wss.flatMap((w) => [...w.tokens.values()]);
  const own = [...ws.tokens.values()];
  const token =
    op.token === 'own' ? own[0] : op.token === 'any' ? all[op.path % Math.max(all.length, 1)] : op.token === 'garbage' ? `garbage.${BODY_CANARY}` : undefined;
  const pending: Promise<void>[] = [];
  const capturing: typeof fetch = async (input, init) => {
    const res = await fetch(input, init);
    const entry: Entry = { label: `mcp client ${init?.method ?? 'GET'} response`, text: '', exempt: new Set() };
    run.entries.push(entry);
    const head = `${res.status}\n${JSON.stringify([...res.headers])}\n`;
    entry.text = head;
    if ((init?.method ?? 'GET') !== 'GET') {
      pending.push(
        withTimeout(res.clone().text(), 3000).then(
          (t) => {
            entry.text = head + t;
          },
          () => undefined,
        ),
      );
    }
    return res;
  };
  const client = new Client({ name: 'secrets-test', version: '0.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp/${targetId}`), {
    requestInit: { headers: token === undefined ? {} : { Authorization: `Bearer ${token}` } },
    fetch: capturing,
  });
  const note = (label: string, v: unknown): void => {
    run.entries.push({ label, text: typeof v === 'string' ? v : JSON.stringify(v), exempt: new Set() });
  };
  try {
    await withTimeout(client.connect(transport), 8000);
    if (op.list) note('mcp listTools', await withTimeout(client.listTools(), 8000));
    const r = await withTimeout(client.callTool({ name: 'demo__read_file', arguments: { path: MCP_PATHS[op.path % MCP_PATHS.length] } }), 8000);
    note('mcp callTool result', r);
    if (r.isError !== true) counts.mcpAllowed++;
  } catch (e) {
    note('mcp client error', e instanceof Error ? `${e.name}: ${e.message}` : String(e));
  } finally {
    await client.close().catch(() => undefined);
    await Promise.allSettled(pending);
  }
}

async function exec(run: Run, op: Op): Promise<void> {
  if (op.t === 'create') {
    await newWs(run);
    return;
  }
  const ws = run.wss[op.w % run.wss.length] as Ws;
  switch (op.t) {
    case 'info':
      await api(run, ws, 'GET info', 'GET', '/api/ws/info');
      return;
    case 'rotate': {
      const { reply, entry } = await api(run, ws, 'POST rotate', 'POST', '/api/ws/key/rotate', { body: {} });
      if (reply.status === 200) {
        const key = (JSON.parse(reply.text) as { key: string }).key;
        registerKey(entry, key);
        ws.key = key;
        counts.rotations++;
      }
      return;
    }
    case 'addDemo': {
      const { reply } = await api(run, ws, 'POST demo', 'POST', '/api/ws/demo', { body: { alias: op.alias } });
      if (reply.status === 201) ws.aliases.set(op.alias, (JSON.parse(reply.text) as { identityId?: string }).identityId);
      return;
    }
    case 'addStub': {
      const headers = STUB_HEADERS[op.hdr % STUB_HEADERS.length];
      const { reply } = await api(run, ws, 'POST server', 'POST', '/api/ws/servers', {
        body: { alias: op.alias, url: STUB_URLS[op.url % STUB_URLS.length], ...(headers === undefined ? {} : { headers }), junk: BODY_CANARY },
      });
      if (reply.status === 201) ws.aliases.set(op.alias, (JSON.parse(reply.text) as { identityId?: string }).identityId);
      return;
    }
    case 'removeServer':
      await api(run, ws, 'DELETE server', 'DELETE', `/api/ws/servers/${op.alias}`);
      ws.aliases.delete(op.alias);
      return;
    case 'approve': {
      for (const [a, identityId] of ws.aliases) {
        if (identityId !== undefined) await api(run, ws, 'approve identity', 'POST', `/api/ws/servers/${a}/identity/approve`, { body: { expectedId: identityId } });
        const tools = await api(run, ws, 'GET tools', 'GET', `/api/ws/servers/${a}/tools`);
        if (tools.reply.status !== 200) continue;
        const list = JSON.parse(tools.reply.text) as Array<{ name: string; fingerprint: string }>;
        for (const t of list) {
          await api(run, ws, 'approve tool', 'POST', `/api/ws/servers/${a}/tools/${t.name}/approve`, { body: { expectedFingerprint: t.fingerprint } });
        }
      }
      return;
    }
    case 'map':
      await api(run, ws, 'PUT resource mapping', 'PUT', '/api/ws/servers/demo/resources/read_file', { body: { arg: op.arg, junk: BODY_CANARY } });
      return;
    case 'changeling':
      await api(run, ws, 'PUT changeling', 'PUT', '/api/ws/demo/changeling', { body: { changed: op.changed } });
      return;
    case 'invite': {
      const { reply, entry } = await api(run, ws, 'POST invitation', 'POST', '/api/ws/invitations', {
        body: {
          label: `inv ${ws.tokens.size}`,
          tools: op.tools,
          prefixes: ['/case/42/'],
          expires: op.expires,
          ...(op.maxCalls === undefined ? {} : { maxCalls: op.maxCalls }),
          ...(op.once === undefined ? {} : { once: op.once }),
          junk: BODY_CANARY,
        },
      });
      if (reply.status === 201) {
        const j = JSON.parse(reply.text) as { view: { id: string }; token: string };
        registerToken(entry, j.token);
        ws.tokens.set(j.view.id, j.token);
      }
      return;
    }
    case 'narrow': {
      const ids = [...ws.tokens.keys()];
      const id = op.unknown || ids.length === 0 ? 'f'.repeat(32) : (ids[op.pick % ids.length] as string);
      const parent = ws.tokens.get(id);
      const token = op.garbage ? `garbage.${BODY_CANARY}` : op.withToken ? parent : undefined;
      const { reply, entry } = await api(run, ws, 'POST narrow', 'POST', `/api/ws/invitations/${id}/narrow`, {
        body: { label: 'child', tools: ['demo__read_file'], prefixes: ['/case/42/notes/'], ...(token === undefined ? {} : { token }), junk: BODY_CANARY },
      });
      if (reply.status === 201) {
        const j = JSON.parse(reply.text) as { view: { id: string }; token: string };
        registerToken(entry, j.token);
        ws.tokens.set(j.view.id, j.token);
        counts.narrowed++;
      }
      return;
    }
    case 'revoke': {
      const ids = [...ws.tokens.keys()];
      const id = op.unknown || ids.length === 0 ? 'f'.repeat(32) : (ids[op.pick % ids.length] as string);
      await api(run, ws, 'POST revoke', 'POST', `/api/ws/invitations/${id}/revoke`, { body: {} });
      return;
    }
    case 'mcp':
      await mcpOp(run, ws, op);
      return;
    case 'read':
      await api(run, ws, `GET ${READS[op.path % READS.length]}`, 'GET', READS[op.path % READS.length] as string);
      return;
    case 'stream':
      await api(run, ws, `stream ${op.kind}`, 'GET', op.kind === 'events' ? `/events/${ws.id}` : '/api/ws/live', { readMs: 120 });
      return;
    case 'bad': {
      const other = run.wss.find((w) => w !== ws);
      const secret = ws.key.split('.')[2] as string;
      const wrong = `${ws.key.slice(0, -1)}${ws.key.endsWith('A') ? 'B' : 'A'}`;
      switch (op.kind) {
        case 'wrongKey':
          await call(run, 'wrong secret', 'GET', '/api/ws/info', { auth: wrong });
          await call(run, 'wrong secret events', 'GET', `/events/${ws.id}`, { auth: wrong });
          return;
        case 'otherWsKey':
          // A key of a different workspace, and a forged key that pairs this id with the other secret.
          await call(run, 'other ws key', 'GET', '/api/ws/info', { auth: other?.key ?? wrong });
          await call(run, 'other ws key on events', 'GET', `/events/${ws.id}`, { auth: other?.key ?? wrong });
          await call(run, 'forged id', 'GET', '/api/ws/info', { auth: `uiw1.${ws.id}.${(other?.key ?? wrong).split('.')[2]}` });
          return;
        case 'garbageKey':
          await call(run, 'garbage key', 'GET', '/api/ws/info', { auth: `garbage.${BODY_CANARY}` });
          await call(run, 'unknown workspace', 'GET', '/api/ws/info', { auth: `uiw1.${'A'.repeat(16)}.${'A'.repeat(43)}` });
          return;
        case 'noKey':
          await call(run, 'no key', 'GET', '/api/ws/invitations');
          await call(run, 'no key stream', 'GET', '/api/ws/live', { readMs: 50 });
          return;
        case 'oversize':
          await api(run, ws, 'oversize body', 'POST', '/api/ws/invitations', { rawBody: JSON.stringify({ junk: `${BODY_CANARY}${'a'.repeat(300 * 1024)}` }), headers: JSON_H });
          await call(run, 'oversize create', 'POST', '/api/workspaces', { rawBody: JSON.stringify({ junk: `${BODY_CANARY}${'a'.repeat(4096)}` }) });
          return;
        case 'oversizeMcp':
          await call(run, 'oversize mcp', 'POST', `/mcp/${ws.id}`, {
            rawBody: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { junk: `${BODY_CANARY}${'a'.repeat(1_200_000)}` } }),
            headers: { Accept: 'application/json, text/event-stream' },
          });
          return;
        case 'badHost':
          await api(run, ws, 'bad host', 'GET', '/api/ws/info', { headers: { Host: 'evil.example' } });
          await call(run, 'bad host mcp', 'POST', `/mcp/${ws.id}`, { rawBody: '{}', headers: { Host: 'evil.example' } });
          return;
        case 'badOrigin':
          await api(run, ws, 'bad origin rotate', 'POST', '/api/ws/key/rotate', { body: {}, headers: { Origin: 'https://evil.example' } });
          await api(run, ws, 'bad origin get', 'GET', '/api/ws/info', { headers: { Origin: 'https://evil.example' } });
          return;
        case 'secretInPath':
          await call(run, 'secret in mcp path', 'POST', `/mcp/${secret}`, { rawBody: '{}' });
          await call(run, 'secret in events path', 'GET', `/events/${secret}`, { auth: wrong });
          await call(run, 'secret in api path', 'GET', `/api/ws/${secret}?key=${secret}`, { auth: wrong });
          await call(run, 'secret in static path', 'GET', `/${secret}?q=${secret}`);
          return;
        case 'unknownPath':
          await api(run, ws, 'unknown api path', 'GET', `/api/ws/${PATH_CANARY}?q=${PATH_CANARY}`);
          await call(run, 'unknown static path', 'GET', `/${PATH_CANARY}?q=${PATH_CANARY}`);
          return;
        case 'wrongType':
          await api(run, ws, 'wrong content type', 'POST', '/api/ws/invitations', { rawBody: `{"junk":"${BODY_CANARY}"}`, headers: { 'Content-Type': 'text/plain' } });
          return;
        case 'badJson':
          await api(run, ws, 'bad json', 'POST', '/api/ws/invitations', { rawBody: `{"junk": "${BODY_CANARY}`, headers: JSON_H });
          return;
        case 'oldKey': {
          // After a rotation the previous key must be refused; before one, a stale-looking key is just wrong.
          await call(run, 'previous key', 'GET', '/api/ws/info', { auth: forbiddenKeyFor(ws) ?? wrong });
          return;
        }
      }
    }
  }
}

/** Any earlier key issued for this workspace id (still forbidden everywhere except its creation response). */
function forbiddenKeyFor(ws: Ws): string | undefined {
  let found: string | undefined;
  for (const [name, value] of forbidden) {
    if (name.startsWith('workspace key#') && value.split('.')[1] === ws.id && value !== ws.key) found = value;
  }
  return found;
}

// A deterministic prefix that reaches every secret-bearing path, so the final assertions do not depend on luck.
const WARMUP: Op[] = [
  { t: 'addDemo', w: 0, alias: 'demo' },
  { t: 'addStub', w: 0, alias: 'stub', url: 0, hdr: 3 },
  { t: 'addStub', w: 0, alias: 'stub2', url: 2, hdr: 1 },
  { t: 'approve', w: 0 },
  { t: 'map', w: 0, arg: 'path' },
  { t: 'invite', w: 0, tools: ['demo__read_file'], expires: '1h' },
  { t: 'narrow', w: 0, pick: 0, unknown: false, withToken: true, garbage: false },
  { t: 'rotate', w: 0 },
  { t: 'bad', w: 0, kind: 'oldKey' },
  { t: 'mcp', w: 0, target: 'own', token: 'own', path: 0, list: true },
  { t: 'mcp', w: 0, target: 'own', token: 'own', path: 1, list: false },
  { t: 'read', w: 0, path: 0 },
  { t: 'read', w: 0, path: 4 },
  { t: 'stream', w: 0, kind: 'events' },
  { t: 'stream', w: 0, kind: 'live' },
  { t: 'revoke', w: 0, pick: 0, unknown: false },
  { t: 'mcp', w: 0, target: 'own', token: 'own', path: 0, list: false },
  { t: 'create' },
  { t: 'bad', w: 1, kind: 'otherWsKey' },
  { t: 'bad', w: 0, kind: 'secretInPath' },
  { t: 'bad', w: 0, kind: 'oversize' },
  { t: 'bad', w: 0, kind: 'oversizeMcp' },
  { t: 'bad', w: 0, kind: 'badHost' },
  { t: 'bad', w: 0, kind: 'badOrigin' },
];

let logTexts: string[] = [];

async function oneRun(ops: readonly Op[], prefix: readonly Op[]): Promise<void> {
  captured = [];
  harness.logs.length = 0;
  const run: Run = { entries: [], wss: [] };
  await newWs(run);
  for (const op of [...prefix, ...ops]) await exec(run, op);
  await new Promise((r) => setTimeout(r, 30));
  for (const ws of run.wss) await registerStored(ws);
  const logs: Entry[] = [
    { label: 'access log', text: harness.logs.join('\n'), exempt: new Set() },
    { label: 'stdout, stderr and console', text: captured.join(''), exempt: new Set() },
  ];
  logTexts.push(...harness.logs);
  everything.push(...run.entries, ...logs);
  const leak = findLeak([...run.entries, ...logs]);
  expect(leak, leak).toBeUndefined();
}

beforeAll(async () => {
  delete process.env['NODE_ENV'];
  dir = await mkdtemp(join(tmpdir(), 'hosted-secrets-'));
  const dist = join(dir, 'dist');
  await mkdir(dist, { recursive: true });
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>watch</title>');
  await writeFile(join(dist, 'app.html'), '<!doctype html><title>hosted</title>');
  config = loadServerConfig({
    HOST: '127.0.0.1',
    ALLOWED_HOSTS: '127.0.0.1',
    DASHBOARD_DIST: dist,
    SANDBOX_DIR: join(dir, 'sandboxes'),
    HOSTED_MODE: '1',
    UNINVITED_MASTER_KEY: MASTER,
    MAX_WORKSPACES: '1000000',
    WORKSPACE_CREATE_MAX: '1000000',
    WS_CALLS_PER_MINUTE: '1000000',
  });
  store = createMemoryWorkspaceStore();
  harness = await startHarness({
    app: { config, hostedSweepMs: 0, hosted: { store, authority: await createAuthority(), demo: createDemoUpstream() } },
  });
  harness.clock.t = Date.now();
  base = `http://127.0.0.1:${harness.port}`;

  forbidden.set('master key (base64)', MASTER);
  forbidden.set('master key (base64url)', MASTER_BYTES.toString('base64url'));
  forbidden.set('master key (hex)', MASTER_BYTES.toString('hex'));
  forbidden.set('master key (upper hex)', MASTER_BYTES.toString('hex').toUpperCase());
  const keys = deriveSubkeys(MASTER);
  addForms('enc subkey', keys.enc);
  addForms('mac subkey', keys.mac);
  forbidden.set('url userinfo', URL_CANARY);
  for (const [i, v] of HEADER_VALUES.entries()) forbidden.set(`literal header value#${i}`, v);
  forbidden.set('literal header canary', 'HDRCANARY');
});

afterAll(async () => {
  await harness?.close();
  await rm(dir, { recursive: true, force: true });
});

describe('hosted secrets', () => {
  it(
    'Property 6: No secret ever leaves the one-time response',
    async () => {
      const spies = [
        vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
          captured.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8'));
          return true;
        }),
        vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
          captured.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8'));
          return true;
        }),
        ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
          vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
            captured.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ') + '\n');
          }),
        ),
      ];
      try {
        // The scan must be able to see its targets: run the fixed prefix first on its own.
        await oneRun([], WARMUP);
        await fc.assert(
          fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 14 }), async (ops) => {
            await oneRun(ops, []);
          }),
        );
      } finally {
        for (const s of spies) s.mockRestore();
      }
      // Every kind of secret was produced, or the scan above proved nothing.
      expect(counts.workspaceKeys).toBeGreaterThan(1);
      expect(counts.rotations).toBeGreaterThan(0);
      expect(counts.tokens).toBeGreaterThan(0);
      expect(counts.narrowed).toBeGreaterThan(0);
      expect(counts.headersStored).toBeGreaterThan(0);
      expect(counts.rootKeys).toBeGreaterThan(1);
      expect(counts.mcpAllowed).toBeGreaterThan(0);
      expect(logTexts.length).toBeGreaterThan(0);
      // Values minted late are checked against all output collected so far.
      const late = findLeak(everything);
      expect(late, late).toBeUndefined();
    },
    900_000,
  );

  it('the scan detects a planted leak', () => {
    const planted = [...forbidden.keys()].filter((n) => n.startsWith('master key (base64)'));
    expect(planted.length).toBeGreaterThan(0);
    const hit = findLeak([{ label: 'planted', text: `x ${forbidden.get(planted[0] as string)} y`, exempt: new Set() }]);
    expect(hit).toContain('master key');
    const root = [...forbidden.keys()].find((n) => n.startsWith('root key hex'));
    expect(root).toBeDefined();
    expect(findLeak([{ label: 'planted', text: forbidden.get(root as string) as string, exempt: new Set() }])).toBeDefined();
  });
});
