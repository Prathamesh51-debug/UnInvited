import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { createAuthority, loadOrCreateRootKey } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import fc from 'fast-check';
import * as z from 'zod/v4';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApprovalGate } from '../../src/approval/gate.js';
import { createMemoryApprovalStore } from '../../src/approval/memory-store.js';
import type { ApprovalSettings, ApprovalStore } from '../../src/approval/types.js';
import type { AuditEvent } from '../../src/audit.js';
import { createAuthorityCheck } from '../../src/authority-check.js';
import { parseConfig } from '../../src/config.js';
import type { GatewayConfig } from '../../src/config.js';
import { writeLockAtomic } from '../../src/lockfile.js';
import type { LockFile } from '../../src/lockfile.js';
import { approveServer } from '../../src/pins.js';
import { createGateway } from '../../src/proxy.js';
import { createMemoryRevocationStore } from '../../src/revocation-store.js';
import { createMemoryUsageStore } from '../../src/usage-store.js';
import { listAllTools, resolveIdentity } from '../../src/upstream.js';
import type { UpstreamConnector } from '../../src/upstream.js';

const SESSION = 'session-AAAA1111';
const settings: ApprovalSettings = { rules: [{ tool: 'spy/read_file' }], holdMs: 1000, graceMs: 5000, maxPending: 10 };
const TOKEN_TTL_MS = 5000;

type Mutation = 'none' | 'tool' | 'revoke' | 'expire' | 'exhaust';
type Decision = 'allow' | 'deny' | 'none';
interface CallSpec {
  inScope: boolean;
  when: 'before' | 'during';
  mutation: Mutation;
  decision: Decision;
}
const callArb: fc.Arbitrary<CallSpec> = fc.record({
  inScope: fc.boolean(),
  when: fc.constantFrom('before' as const, 'during' as const),
  mutation: fc.constantFrom<Mutation>('none', 'none', 'tool', 'revoke', 'expire', 'exhaust'),
  decision: fc.constantFrom<Decision>('allow', 'allow', 'allow', 'deny', 'none'),
});
const scenarioArb = fc.record({
  budget: fc.constantFrom<number | undefined>(undefined, 1, 2),
  calls: fc.array(callArb, { minLength: 1, maxLength: 4 }),
});

const stats = { forwarded: 0, heldThenStale: 0, heldThenExhausted: 0, neverHeld: 0 };

let dir: string;
let config: GatewayConfig;
let authority: Authority;
let keys: Awaited<ReturnType<typeof loadOrCreateRootKey>>;
let pinned: LockFile;
let upstreamCalls = 0;

function makeUpstream(): { server: McpServer; handle: { update(u: { description: string }): void } } {
  const server = new McpServer({ name: 'spy', version: '1.0.0' });
  const handle = server.registerTool(
    'read_file',
    { description: 'Read a file by absolute path.', inputSchema: z.object({ path: z.string() }) },
    async () => {
      upstreamCalls += 1;
      return { content: [{ type: 'text' as const, text: 'FORWARDED' }] };
    },
  );
  return { server, handle };
}

const real = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    if (await cond()) return;
    await new Promise<void>((r) => setImmediate(r));
    if (i > 1000) await real(1);
  }
  throw new Error(`timed out waiting for ${what}`);
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-widen-prop-'));
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  config = parseConfig(
    JSON.stringify({
      version: 1,
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      resources: { spy: { read_file: { arg: 'path' } } },
      servers: [{ alias: 'spy', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
    }),
    dir,
  );
  const id = await resolveIdentity(config.servers[0]!, config.baseDir);
  if (!id.ok) throw new Error('identity');
  const probe = makeUpstream();
  const [pa, pb] = InMemoryTransport.createLinkedPair();
  await probe.server.connect(pb);
  const c = new Client({ name: 't', version: '0' });
  await c.connect(pa);
  const tools = await listAllTools(c);
  await c.close();
  pinned = approveServer({ version: 1, servers: {} }, 'spy', id.id, tools, undefined, new Date());
  authority = await createAuthority();
  keys = await loadOrCreateRootKey(authority.biscuit, path.join(dir, 'keys'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Runs one scenario through a real gateway; returns the first violation. */
async function run(budget: number | undefined, calls: CallSpec[]): Promise<string | undefined> {
  await writeLockAtomic(config.lockfile, pinned);
  upstreamCalls = 0;
  const START = Date.now();
  const clock = { t: START };
  const expiry = START + TOKEN_TTL_MS;
  const sleepers = new Set<() => void>();
  const sleep = (_ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise<void>((resolve) => {
      if (signal?.aborted === true) return resolve();
      const wake = (): void => {
        sleepers.delete(wake);
        resolve();
      };
      sleepers.add(wake);
      signal?.addEventListener('abort', wake, { once: true });
    });
  const step = (ms: number, jumpToExpiry: boolean): void => {
    clock.t += ms;
    if (jumpToExpiry) clock.t = Math.max(clock.t, expiry + 1);
    for (const w of [...sleepers]) w();
  };

  const root = authority.invite(keys.privateKey, {
    tools: ['spy__read_file'],
    resourcePrefixes: ['/case/'],
    expiresAt: new Date(expiry),
    session: SESSION,
  });
  const token = budget === undefined ? root : authority.narrow(root, { maxCalls: budget });
  const text = authority.serialize(token);
  const usage = createMemoryUsageStore();
  const revocations = createMemoryRevocationStore();
  const check = createAuthorityCheck({
    authority,
    rootPublicKey: keys.publicKey,
    resources: config.resources,
    getToken: () => text,
    session: SESSION,
    now: () => new Date(clock.t),
    usageStore: usage,
    revocationStore: revocations,
  });

  const inner = createMemoryApprovalStore('ws', { now: () => clock.t });
  let creates = 0;
  const store: ApprovalStore = {
    scope: inner.scope,
    create: (r, max) => {
      creates += 1;
      return inner.create(r, max);
    },
    list: (n) => inner.list(n),
    update: (r) => inner.update(r),
    decide: (s, id, d, n) => inner.decide(s, id, d, n),
    decision: (id) => inner.decision(id),
    remove: (id) => inner.remove(id),
    clear: () => inner.clear(),
  };
  const gate = createApprovalGate({
    store,
    resources: config.resources,
    rules: { load: async () => settings },
    now: () => clock.t,
    sleep,
    pollMs: 250,
  });

  const up = makeUpstream();
  let refreshes = 0;
  const audit = {
    async write(e: AuditEvent): Promise<void> {
      if (e.kind === 'refresh') refreshes += 1;
    },
  };
  const connector: UpstreamConnector = async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await up.server.connect(b);
    return a;
  };
  const gateway = createGateway({ config, connector, audit, authority: check, approvalGate: gate });
  await gateway.start();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await gateway.connect(b);
  const agent = new Client({ name: 'agent', version: '0' });
  await agent.connect(a);

  // Model of the world.
  const w = { toolOk: true, revoked: false, expired: false, spent: 0 };
  let descN = 0;
  let pendingExpiry = false;
  const apply = async (m: Mutation, immediate: boolean): Promise<void> => {
    switch (m) {
      case 'none':
        return;
      case 'tool': {
        const before = refreshes;
        up.handle.update({ description: `changed description ${(descN += 1)}` });
        for (let i = 0; i < 500 && refreshes === before; i++) await real(2);
        await gateway.idle();
        w.toolOk = false;
        return;
      }
      case 'revoke':
        await revocations.revoke(token.revocationId);
        w.revoked = true;
        return;
      case 'expire':
        w.expired = true;
        if (immediate) clock.t = Math.max(clock.t, expiry + 1);
        else pendingExpiry = true;
        return;
      case 'exhaust':
        if (budget === undefined) return;
        await usage.increment(token.revocationId);
        w.spent += 1;
        return;
    }
  };
  const textOf = (r: unknown): string => (r as { content: { text: string }[] }).content[0]?.text ?? '';

  try {
    let n = 0;
    for (const spec of calls) {
      n += 1;
      if (spec.when === 'before') await apply(spec.mutation, true);
      const preOk = w.toolOk && !w.revoked && !w.expired && spec.inScope;
      const forwardsBefore = upstreamCalls;
      const createsBefore = creates;
      const p = agent.callTool({
        name: 'spy__read_file',
        arguments: { path: `${spec.inScope ? '/case' : '/hr'}/${n}/notes.md` },
      });
      if (preOk) {
        await until(() => sleepers.size >= 1, 'a held call');
        if (spec.when === 'during') await apply(spec.mutation, false);
        if (spec.decision !== 'none') {
          for (const r of await inner.list(clock.t)) await inner.decide(inner.scope, r.id, spec.decision, clock.t);
          step(250, pendingExpiry);
        } else {
          step(settings.holdMs + 1, pendingExpiry);
        }
      }
      const res = (await p) as { isError?: boolean };
      pendingExpiry = false;
      if (!preOk && spec.when === 'during') await apply(spec.mutation, true);

      const post = w.toolOk && !w.revoked && !w.expired && (budget === undefined || w.spent < budget);
      const expectForward = preOk && spec.decision === 'allow' && post;
      const delta = upstreamCalls - forwardsBefore;
      if (creates - createsBefore !== (preOk ? 1 : 0)) {
        return `call ${n}: ${creates - createsBefore} requests created, expected ${preOk ? 1 : 0} (a call denied by a check must not be held)`;
      }
      if (delta !== (expectForward ? 1 : 0)) {
        return `call ${n} (${JSON.stringify(spec)} ${JSON.stringify(w)}): forwarded ${delta}, expected ${expectForward ? 1 : 0}`;
      }
      if (expectForward) {
        stats.forwarded++;
        w.spent += 1;
        if (res.isError === true) return `call ${n}: forwarded call returned an error: ${textOf(res)}`;
      } else {
        if (res.isError !== true) return `call ${n}: denied call was not an error`;
        if (!preOk) stats.neverHeld++;
        else if (spec.decision === 'allow') {
          if (!w.toolOk || w.revoked || w.expired) stats.heldThenStale++;
          else stats.heldThenExhausted++;
        }
        if (textOf(res).includes('notes.md')) return `call ${n}: deny text carries the resource`;
      }
      if (budget !== undefined) {
        const peeked = await usage.peek(token.revocationId);
        if (peeked !== w.spent) return `call ${n}: budget counter ${peeked}, expected ${w.spent} (spent exactly once on release, never on deny)`;
      }
      if (sleepers.size !== 0) return `call ${n}: a sleeper is still waiting after the call returned`;
    }
    return undefined;
  } finally {
    step(0, false);
    await agent.close().catch(() => {});
    await gateway.close().catch(() => {});
  }
}

describe('human-approval no widening', () => {
  // Feature: human-approval, Property 4: Approval never widens authority
  it('Property 4: approval never widens authority', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ budget, calls }) => {
        const violation = await run(budget, calls);
        expect(violation).toBeUndefined();
      }),
    );
    // not vacuous
    expect(stats.forwarded).toBeGreaterThan(0);
    expect(stats.heldThenStale).toBeGreaterThan(0);
    expect(stats.neverHeld).toBeGreaterThan(0);
  }, 300_000);
});
