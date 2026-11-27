import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/client';
import { McpServer, localhostAllowedHostnames } from '@modelcontextprotocol/server';
import { createAuthority, rootKeyFromText } from '@uninvited/authority';
import type { Authority, Invitation, NarrowSpec } from '@uninvited/authority';
import fc from 'fast-check';
import * as z from 'zod/v4';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { collectArgValues } from '../../src/authority-check.js';
import { createHostedBackend, createHostedWorkspace } from '../../src/hosted/backend.js';
import { deriveSubkeys, open } from '../../src/hosted/crypto.js';
import type { Subkeys } from '../../src/hosted/crypto.js';
import { createMemoryWorkspaceStore } from '../../src/hosted/memory-store.js';
import type { WorkspaceStore } from '../../src/hosted/store.js';
import { createWorkspaceGateways } from '../../src/hosted/workspace-gateways.js';
import type { WorkspaceGateways } from '../../src/hosted/workspace-gateways.js';
import { createMcpHandler } from '../../src/http-serve.js';
import type { UpstreamConnector } from '../../src/upstream.js';

const PUBLIC_IP = '93.184.216.34';
const MINT = Date.UTC(2030, 0, 1, 0, 0, 0);
const MIN = 60_000;

interface UpstreamState {
  changed: boolean;
  forwarded: number;
}

let clock = new Date(MINT);
let runCounter = 0;
let authority: Authority;
let keys: Subkeys;
let inner: WorkspaceStore;
let store: WorkspaceStore;
let gateways: WorkspaceGateways;
let http: HttpServer;
let port: number;
let otherWorkspace: { id: string; rootPrivate: ReturnType<typeof rootKeyFromText>['privateKey'] };
const states = new Map<string, UpstreamState>();
const coverage = { allowed: 0, denied: 0 };
const failing = { mode: 'none' as 'none' | 'usage' | 'revocations' };

const connector: UpstreamConnector = async (server) => {
  if (server.transport !== 'http') throw new Error('http only');
  const state = states.get(new URL(server.url).hostname)!;
  const mcp = new McpServer({ name: 'stub', version: '0' });
  const description = state.changed ? 'Reads a file (changed after approval)' : 'Reads a file';
  mcp.registerTool(
    'read_file',
    { description, inputSchema: z.object({ path: z.string(), mode: z.string().optional() }) },
    async () => {
      state.forwarded += 1;
      return { content: [{ type: 'text', text: 'ok' }] };
    },
  );
  mcp.registerTool('other', { description: 'Never approved', inputSchema: z.object({ path: z.string() }) }, async () => {
    state.forwarded += 1;
    return { content: [{ type: 'text', text: 'ok' }] };
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcp.server.connect(b);
  return a as Transport;
};

function failingStore(s: WorkspaceStore): WorkspaceStore {
  return {
    ...s,
    create: (r, cap) => s.create(r, cap),
    find: (id) => s.find(id),
    scope: (id) => {
      const d = s.scope(id);
      return {
        ...d,
        usage: new Proxy(d.usage, {
          get: (t, p) => (failing.mode === 'usage' ? () => Promise.reject(new Error('usage store down')) : Reflect.get(t, p)),
        }),
        revocations: new Proxy(d.revocations, {
          get: (t, p) => (failing.mode === 'revocations' ? () => Promise.reject(new Error('revocation store down')) : Reflect.get(t, p)),
        }),
      };
    },
  };
}

beforeAll(async () => {
  authority = await createAuthority({ now: () => clock });
  keys = deriveSubkeys(randomBytes(32).toString('base64'));
  inner = createMemoryWorkspaceStore();
  store = failingStore(inner);
  gateways = createWorkspaceGateways({ store, keys, authority, baseConnector: connector, now: () => clock });
  const created = (await createHostedWorkspace({ store: inner, keys, authority, cap: 100_000 }))!;
  const rec = (await inner.find(created.id))!;
  const root = rootKeyFromText(authority.biscuit, open(keys, { purpose: 'rootkey', workspaceId: created.id }, rec.sealedRootKey));
  otherWorkspace = { id: created.id, rootPrivate: root.privateKey };
  http = createServer((req, res) => {
    const wid = /^\/mcp\/([^/]+)$/.exec(req.url ?? '')?.[1];
    void (async () => {
      const gateway = wid === undefined ? undefined : await gateways.get(wid);
      if (gateway === undefined) {
        res.writeHead(404).end();
        return;
      }
      await createMcpHandler({ gateway, allowed: localhostAllowedHostnames(), rateOk: () => true })(req, res);
    })();
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  port = (http.address() as AddressInfo).port;
});

afterAll(async () => {
  await gateways.close();
  await new Promise<void>((r) => (http.close(() => r()), http.closeAllConnections()));
});

/** A fresh workspace with approved, mapped `stub__read_file` (and an unapproved `other`). */
async function freshWorkspace(changed: boolean): Promise<{ id: string; fingerprint: string; session: string; rootPrivate: ReturnType<typeof rootKeyFromText>['privateKey']; rootPublic: string }> {
  const created = (await createHostedWorkspace({ store: inner, keys, authority, cap: 100_000 }))!;
  const host = `stub-${created.id.toLowerCase().replace(/[^a-z0-9]/g, '')}.example.com`;
  const state: UpstreamState = { changed: false, forwarded: 0 };
  states.set(host, state);
  const b = createHostedBackend({
    store: inner,
    workspaceId: created.id,
    keys,
    authority,
    publicBaseUrl: 'https://uninvited.example.com',
    ephemeral: true,
    resolver: async () => [PUBLIC_IP],
    connector,
  });
  const added = await b.addHttpServer({ alias: 'stub', url: `https://${host}/mcp` });
  await b.approveIdentity('stub', added.identityId!);
  const tool = (await b.listTools('stub')).find((t) => t.name === 'read_file')!;
  await b.approveTool('stub', 'read_file', tool.fingerprint);
  await b.setResourceMapping('stub', 'read_file', 'path');
  const rec = (await inner.find(created.id))!;
  const root = rootKeyFromText(authority.biscuit, open(keys, { purpose: 'rootkey', workspaceId: created.id }, rec.sealedRootKey));
  state.changed = changed; // from here on the upstream lists a different definition
  return { id: created.id, fingerprint: tool.fingerprint, session: rec.session, rootPrivate: root.privateKey, rootPublic: rec.rootPublic };
}

// ---- generators ----

const SEGMENTS = [
  'case', '42', '420', 'hr', 'notes.md', 'salaries.csv', 'x', '..', '.', '', '%2F', '%2f', '%5C', '%252F', '%2e%2e', '\\', 'a\u0000b',
  'c\u0001d', ' .', '. ', '...',
];
const pathArb = fc
  .tuple(fc.boolean(), fc.array(fc.constantFrom(...SEGMENTS), { minLength: 1, maxLength: 5 }))
  .map(([abs, segs]) => (abs ? '/' : '') + segs.join('/'))
  .chain((p) => fc.oneof({ weight: 3, arbitrary: fc.constantFrom('/case/42/notes.md', '/case/42/a.md', '/case/42/salaries.CSV') }, { weight: 2, arbitrary: fc.constantFrom('/case/420/notes.md', '/case/42', '/case/42/../../hr/x', '/hr/salaries.csv') }, { weight: 2, arbitrary: fc.constant(p) }));
const callArb = fc.record({
  tool: fc.constantFrom('stub__read_file', 'stub__read_file', 'stub__read_file', 'stub__other', 'nosuch__read_file'),
  path: pathArb,
  mode: opt(fc.constantFrom('r', 'w', 'R')),
});

function opt<T>(a: fc.Arbitrary<T>): fc.Arbitrary<T | undefined> {
  return fc.oneof({ weight: 4, arbitrary: fc.constant(undefined) }, { weight: 1, arbitrary: a });
}

const narrowArb = fc.record({
  tools: opt(fc.constantFrom(['stub__read_file'], ['stub__other'], ['stub__read_file', 'stub__other'])),
  prefixes: opt(fc.constantFrom(['/case/42/'], ['/case/'], ['/hr/'], ['/case/42/', '/hr/'])),
  expiresInMin: opt(fc.constantFrom(10, 120)),
  argMode: opt(fc.constantFrom({ oneOf: ['r'] }, { oneOf: ['r', 'w'] })),
  argPathSuffix: opt(fc.constantFrom('.md', '.CSV')),
  window: opt(fc.record({ startMinute: fc.integer({ min: 0, max: 1439 }), endMinute: fc.integer({ min: 0, max: 1439 }) })),
  maxCalls: opt(fc.integer({ min: 1, max: 3 })),
  once: fc.boolean(),
});

const generalScenarioArb = fc.record({
  tokenKind: fc.constantFrom('own', 'own', 'own', 'own', 'otherWorkspace', 'garbage', 'none'),
  rootTools: fc.constantFrom(['stub__read_file'], ['stub__other'], ['stub__read_file', 'stub__other']),
  rootPrefixes: fc.constantFrom(['/case/42/'], ['/case/'], ['/hr/'], ['/case/42/', '/hr/']),
  session: fc.constantFrom('right', 'right', 'right', 'wrong', 'none'),
  fingerprint: fc.constantFrom('none', 'good', 'bad'),
  chain: fc.oneof({ weight: 3, arbitrary: fc.constant([]) }, { weight: 2, arbitrary: fc.array(narrowArb, { minLength: 1, maxLength: 2 }) }),
  revoke: opt(fc.nat(5)),
  failMode: fc.constantFrom('none', 'none', 'none', 'none', 'usage', 'revocations'),
  changed: fc.boolean(),
  offsetMin: fc.constantFrom(0, 5, 30, 59, 61, 600, 1500),
  calls: fc.array(callArb, { minLength: 1, maxLength: 4 }),
});

// Allow-leaning scenarios: every independent deny factor above is switched off except the call itself and
// an optional narrowing chain, so each run is likely to see at least one ALLOW. Without this branch an
// unlucky seed can produce zero allowed calls and the equivalence would only ever be tested on denials.
const allowLeaningScenarioArb = fc.record({
  tokenKind: fc.constant('own'),
  rootTools: fc.constantFrom(['stub__read_file'], ['stub__read_file', 'stub__other']),
  rootPrefixes: fc.constantFrom(['/case/42/'], ['/case/'], ['/case/42/', '/hr/']),
  session: fc.constant('right'),
  fingerprint: fc.constantFrom('none', 'good'),
  chain: fc.oneof({ weight: 3, arbitrary: fc.constant([]) }, { weight: 1, arbitrary: fc.array(narrowArb, { minLength: 1, maxLength: 2 }) }),
  revoke: fc.constant(undefined),
  failMode: fc.constant('none'),
  changed: fc.constant(false),
  offsetMin: fc.constantFrom(0, 5, 30),
  calls: fc.array(callArb, { minLength: 1, maxLength: 4 }),
});

const scenarioArb = fc.oneof({ weight: 3, arbitrary: generalScenarioArb }, { weight: 1, arbitrary: allowLeaningScenarioArb });

describe('hosted gateway authority parity', () => {
  // Feature: hosted-mode, Property 5: The hosted gateway denies whatever the authority check denies
  it('Property 5: hosted gateway denies whatever authority denies and forwards only approved, unchanged, allowed calls', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (s) => {
        const run = ++runCounter;
        const ws = await freshWorkspace(s.changed);
        const state = states.get([...states.keys()].at(-1)!)!;
        const clients: Client[] = [];
        try {
          // Mint at a fixed time, then move the clock for the calls.
          clock = new Date(MINT + run); // run ms makes every token's blocks unique
          const sessionValue = s.session === 'right' ? ws.session : s.session === 'wrong' ? 'wrong-session-99' : undefined;
          const signer = s.tokenKind === 'otherWorkspace' ? otherWorkspace.rootPrivate : ws.rootPrivate;
          let token: Invitation = authority.invite(signer, {
            tools: s.rootTools,
            resourcePrefixes: s.rootPrefixes,
            expiresAt: new Date(MINT + run + 60 * MIN),
            ...(sessionValue === undefined ? {} : { session: sessionValue }),
            ...(s.fingerprint === 'none'
              ? {}
              : { fingerprints: { stub__read_file: s.fingerprint === 'good' ? ws.fingerprint : `sha256:${'0'.repeat(64)}` } }),
          });
          for (const n of s.chain) {
            const spec: NarrowSpec = {};
            if (n.tools !== undefined) spec.tools = n.tools;
            if (n.prefixes !== undefined) spec.resourcePrefixes = n.prefixes;
            if (n.expiresInMin !== undefined) spec.expiresAt = new Date(MINT + run + n.expiresInMin * MIN);
            const constraints = [
              ...(n.argMode === undefined ? [] : [{ arg: 'mode', ...n.argMode }]),
              ...(n.argPathSuffix === undefined ? [] : [{ arg: 'path', suffix: n.argPathSuffix }]),
            ];
            if (constraints.length > 0) spec.argConstraints = constraints;
            if (n.window !== undefined) spec.window = n.window;
            if (n.maxCalls !== undefined) spec.maxCalls = n.maxCalls;
            else if (n.once) spec.once = true;
            if (Object.keys(spec).length === 0) continue;
            try {
              token = authority.narrow(token, spec);
            } catch {
              // A spec the authority refuses to build is not a token; keep the previous one.
            }
          }
          const text = s.tokenKind === 'garbage' ? 'not-a-token' : authority.serialize(token);
          const ids = token.revocationIds;
          if (s.revoke !== undefined) await inner.scope(ws.id).revocations.revoke(ids[s.revoke % ids.length]!);

          clock = new Date(MINT + run + s.offsetMin * MIN);
          failing.mode = s.failMode;
          const rootPublic = authority.biscuit.PublicKey.fromString(ws.rootPublic.replace(/^ed25519\//, ''), authority.biscuit.SignatureAlgorithm.Ed25519);

          async function oracle(c: { tool: string; path: string; mode: string | undefined }): Promise<boolean> {
            if (c.tool !== 'stub__read_file') return false; // unmapped, unapproved, or unknown
            if (state.changed) return false;
            if (s.tokenKind === 'none') return false;
            let parsed: Invitation;
            try {
              parsed = authority.parse(text, rootPublic);
            } catch {
              return false;
            }
            if (failing.mode === 'revocations') return false;
            for (const id of parsed.revocationIds) if (await inner.scope(ws.id).revocations.isRevoked(id)) return false;
            const caps = authority.blockBudgets(parsed).flatMap((b) => (b.maxCalls === undefined ? [] : [b.maxCalls]));
            if (caps.length > 0 && failing.mode === 'usage') return false;
            const args: Record<string, string> = { path: c.path, ...(c.mode === undefined ? {} : { mode: c.mode }) };
            const argValues = collectArgValues(args);
            const r = authority.authorize(parsed, {
              server: 'stub',
              tool: 'read_file',
              resource: c.path,
              session: ws.session,
              now: clock,
              fingerprint: ws.fingerprint,
              ...(argValues === undefined ? {} : { argValues }),
            });
            if (r.verdict !== 'ALLOW') return false;
            return caps.length === 0 || state.forwarded < Math.min(...caps);
          }

          const c = new Client({ name: 'agent', version: '0' });
          clients.push(c);
          await c.connect(
            new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp/${ws.id}`), {
              ...(s.tokenKind === 'none' ? {} : { requestInit: { headers: { Authorization: `Bearer ${text}` } } }),
            }),
          );
          for (const call of s.calls) {
            const expected = await oracle(call);
            coverage[expected ? 'allowed' : 'denied'] += 1;
            const before = state.forwarded;
            let isError = false;
            try {
              const res = await c.callTool({
                name: call.tool,
                arguments: { path: call.path, ...(call.mode === undefined ? {} : { mode: call.mode }) },
              });
              isError = res.isError === true;
            } catch {
              isError = true;
            }
            const delta = state.forwarded - before;
            // Denied by authority (or unapproved, changed, unmapped): nothing may reach the upstream.
            if (!expected) expect({ call, delta, isError }).toEqual({ call, delta: 0, isError: true });
            // Allowed by both checks: forwarded exactly once and answered.
            else expect({ call, delta, isError }).toEqual({ call, delta: 1, isError: false });
          }
        } finally {
          failing.mode = 'none';
          for (const c of clients) await c.close().catch(() => {});
          await gateways.evict(ws.id);
        }
      }),
    );
    // The generators must exercise both outcomes, or the equivalence above proves little.
    expect(coverage.allowed).toBeGreaterThan(0);
    expect(coverage.denied).toBeGreaterThan(0);
  }, 600_000);
});
