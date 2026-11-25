import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createAuthority, loadOrCreateRootKey } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import { createCryptFilesServer } from '@uninvited/demo-servers';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuthorityCheck } from '../src/authority-check.js';
import { parseConfig } from '../src/config.js';
import type { GatewayConfig } from '../src/config.js';
import { createGatewayEvents } from '../src/events.js';
import { currentBearerToken, startHttpServe } from '../src/http-serve.js';
import { writeLockAtomic } from '../src/lockfile.js';
import { approveServer } from '../src/pins.js';
import { createGateway } from '../src/proxy.js';
import { createMemoryRevocationStore } from '../src/revocation-store.js';
import { listAllTools, resolveIdentity } from '../src/upstream.js';
import type { UpstreamConnector } from '../src/upstream.js';
import { createMemoryUsageStore } from '../src/usage-store.js';

const SESSION = 'session-abcdef12';
const GARBAGE = 'not-a-token';

let dir: string;
let authority: Authority;
let tokens: Record<TokenName, string | undefined>;
let revokedId: string;
let rootPublic: Parameters<typeof createAuthorityCheck>[0]['rootPublicKey'];
// Per (drift, side) config: same servers and resources, separate audit logs; drift selects the lock file.
const configs = {} as Record<string, GatewayConfig>;
const dirs: string[] = [];
// Pristine lock text per drift setting. The gateway records observations into its lock, so every run
// gives each side its own freshly written copy.
const pristine: Record<string, string> = {};

type TokenName =
  | 'none'
  | 'garbage'
  | 'full'
  | 'narrowed'
  | 'argRule'
  | 'argSuffix'
  | 'once'
  | 'twice'
  | 'wrongSession'
  | 'revoked';
const tokenNames: TokenName[] = [
  'none',
  'garbage',
  'full',
  'full',
  'narrowed',
  'argRule',
  'argRule',
  'argSuffix',
  'argSuffix',
  'once',
  'twice',
  'wrongSession',
  'revoked',
];

const connector: UpstreamConnector = async () => {
  const handle = await createCryptFilesServer();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await handle.server.connect(b);
  return a;
};

async function writeLock(config: GatewayConfig, drift: boolean): Promise<void> {
  const server = config.servers[0]!;
  const id = await resolveIdentity(server, config.baseDir);
  if (!id.ok) throw new Error('identity');
  const client = new Client({ name: 't', version: '0' });
  await client.connect(await connector(server, config.baseDir));
  const listed = await listAllTools(client);
  await client.close();
  const tools = drift ? listed.map((t) => ({ ...t, description: `${t.description ?? ''} (approved earlier)` })) : listed;
  await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'crypt', id.id, tools, undefined, new Date()));
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-parity-'));
  dirs.push(dir);
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  for (const drift of [false, true]) {
    for (const side of ['mem', 'http']) {
      const key = `${drift ? 'drift' : 'ok'}-${side}`;
      configs[key] = parseConfig(
        JSON.stringify({
          version: 1,
          lockfile: `${key}.lock`,
          auditLog: `audit-${key}.jsonl`,
          servers: [{ alias: 'crypt', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
          resources: { crypt: { read_file: { arg: 'path' }, list_files: { arg: 'prefix' } } },
        }),
        dir,
      );
    }
    const memConfig = configs[`${drift ? 'drift' : 'ok'}-mem`]!;
    await writeLock(memConfig, drift);
    pristine[drift ? 'drift' : 'ok'] = await readFile(memConfig.lockfile, 'utf8');
  }
  authority = await createAuthority();
  const keys = await loadOrCreateRootKey(authority.biscuit, path.join(dir, 'keys'));
  rootPublic = keys.publicKey;
  const spec = {
    tools: ['crypt__read_file', 'crypt__list_files'],
    resourcePrefixes: ['/case/42/'],
    expiresAt: new Date(Date.now() + 3_600_000),
    session: SESSION,
  };
  const full = authority.invite(keys.privateKey, spec);
  const revoked = authority.narrow(full, { delegatedTo: 'revoked-child' });
  revokedId = revoked.revocationId;
  const text = (t: ReturnType<Authority['invite']>): string => authority.serialize(t);
  tokens = {
    none: undefined,
    garbage: GARBAGE,
    full: text(full),
    narrowed: text(authority.narrow(full, { resourcePrefixes: ['/case/42/sub/'] })),
    argRule: text(authority.narrow(full, { argConstraints: [{ arg: 'path', oneOf: ['/case/42/notes.md'] }] })),
    argSuffix: text(authority.narrow(full, { argConstraints: [{ arg: 'path', suffix: '.MD' }] })),
    once: text(authority.narrow(full, { once: true })),
    twice: text(authority.narrow(full, { maxCalls: 2 })),
    wrongSession: text(authority.invite(keys.privateKey, { ...spec, session: 'other-session-9' })),
    revoked: text(revoked),
  };
});

afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

type Op =
  | { op: 'list'; token: TokenName }
  | { op: 'call'; token: TokenName; tool: string; args: Record<string, unknown> }
  | { op: 'method'; token: TokenName };

const pathArb = fc.oneof(
  fc.constantFrom(
    '/case/42/notes.md',
    '/case/42/a.txt',
    '/case/42/sub/x.md',
    '/hr/salaries.csv',
    '/case/420/x',
    '/case/42/../../hr/x',
    '/case/42/%2e%2e/hr/x',
    '/case/42/%252F/x',
    '/case/42\\..\\hr',
    '/case/42/\u0000x',
    'relative/path',
    '',
  ),
  fc.string({ maxLength: 20 }),
);
const argsArb = fc.oneof(
  pathArb.map((p) => ({ path: p })),
  pathArb.map((p) => ({ prefix: p })),
  fc.constant({}),
  fc.constant({ path: 7 }),
);
const toolArb = fc.constantFrom(
  'crypt__read_file',
  'crypt__read_file',
  'crypt__list_files',
  'crypt__nope',
  'other__read_file',
  'read_file',
);
const tokenArb = fc.constantFrom(...tokenNames);
const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 1, arbitrary: tokenArb.map((token): Op => ({ op: 'list', token })) },
  { weight: 1, arbitrary: tokenArb.map((token): Op => ({ op: 'method', token })) },
  {
    weight: 6,
    arbitrary: fc.record({ token: tokenArb, tool: toolArb, args: argsArb }).map((o): Op => ({ op: 'call', ...o })),
  },
);

type Outcome =
  | { kind: 'tools'; names: string[] }
  | { kind: 'result'; isError: boolean; content: unknown }
  | { kind: 'error'; code: number | undefined };

interface Side {
  run(op: Op): Promise<Outcome>;
  events(): unknown[];
  close(): Promise<void>;
}

async function buildGateway(key: string, getToken: () => string | undefined) {
  await writeFile(configs[key]!.lockfile, pristine[key.split('-')[0]!]!);
  const events = createGatewayEvents();
  const revocationStore = createMemoryRevocationStore();
  await revocationStore.revoke(revokedId);
  const gateway = createGateway({
    config: configs[key]!,
    connector,
    events,
    authority: createAuthorityCheck({
      authority,
      rootPublicKey: rootPublic,
      resources: configs[key]!.resources,
      getToken,
      session: SESSION,
      now: () => new Date(),
      usageStore: createMemoryUsageStore(),
      revocationStore,
    }),
  });
  await gateway.start();
  const snapshot = (): unknown[] =>
    events.history().map((e) => ({ kind: e.kind, alias: e.alias, tool: e.tool, reason: e.reason }));
  return { gateway, snapshot };
}

function rpcFor(op: Op): { method: string; params: Record<string, unknown> } {
  if (op.op === 'list') return { method: 'tools/list', params: {} };
  if (op.op === 'method') return { method: 'resources/list', params: {} };
  return { method: 'tools/call', params: { name: op.tool, arguments: op.args } };
}

async function memorySide(drift: boolean): Promise<Side> {
  let current: string | undefined;
  const { gateway, snapshot } = await buildGateway(`${drift ? 'drift' : 'ok'}-mem`, () => current);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await gateway.connect(b);
  const client = new Client({ name: 'agent', version: '0' });
  await client.connect(a);
  return {
    async run(op) {
      current = tokens[op.token];
      try {
        // Raw requests, not listTools/callTool: the SDK client lists tools itself before a call, which
        // would add gateway traffic that the HTTP side does not have.
        const rpc = rpcFor(op);
        const r = (await client.request({ method: rpc.method, params: rpc.params } as never)) as {
          tools?: Array<{ name: string }>;
          isError?: boolean;
          content?: unknown;
        };
        if (op.op === 'list') return { kind: 'tools', names: (r.tools ?? []).map((t) => t.name).sort() };
        return { kind: 'result', isError: r.isError === true, content: r.content ?? null };
      } catch (e) {
        return { kind: 'error', code: (e as { code?: number }).code };
      }
    },
    events: () => {
      return snapshot();
    },
    async close() {
      await client.close().catch(() => {});
      await gateway.close();
    },
  };
}

async function httpSide(drift: boolean): Promise<Side> {
  const { gateway, snapshot } = await buildGateway(`${drift ? 'drift' : 'ok'}-http`, currentBearerToken);
  const http = await startHttpServe({ gateway, port: 0 });
  let id = 0;
  return {
    async run(op) {
      const rpc = rpcFor(op);
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      };
      const token = tokens[op.token];
      if (token !== undefined) headers['authorization'] = `Bearer ${token}`;
      const res = await fetch(`http://127.0.0.1:${http.port}/mcp`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: rpc.method, params: rpc.params }),
      });
      const body = (await res.json()) as {
        result?: { tools?: Array<{ name: string }>; isError?: boolean; content?: unknown };
        error?: { code?: number };
      };
      if (body.error !== undefined) return { kind: 'error', code: body.error.code };
      if (op.op === 'list') return { kind: 'tools', names: (body.result?.tools ?? []).map((t) => t.name).sort() };
      return { kind: 'result', isError: body.result?.isError === true, content: body.result?.content ?? null };
    },
    events: () => snapshot(),
    async close() {
      await http.close();
      await gateway.close();
    },
  };
}

describe('transport parity', () => {
  // Feature: engine-remote-rules, Property 5: Transport parity
  // **Validates: Requirements 2.6, 4.1, 4.6, 9.4**
  it('Property 5: the in-memory and HTTP gateways give the same decisions, error codes, and events', async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.array(opArb, { minLength: 1, maxLength: 12 }), async (drift, ops) => {
        const mem = await memorySide(drift);
        const http = await httpSide(drift);
        try {
          for (const op of ops) {
            const [m, h] = [await mem.run(op), await http.run(op)];
            expect(h, JSON.stringify(op)).toEqual(m);
          }
          expect(http.events()).toEqual(mem.events());
        } finally {
          await mem.close();
          await http.close();
        }
      }),
    );
  }, 300_000);
});
