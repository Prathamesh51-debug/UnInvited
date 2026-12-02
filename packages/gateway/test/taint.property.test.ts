import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import * as z from 'zod/v4';
import { createApprovalGate } from '../src/approval/gate.js';
import { createMemoryApprovalStore } from '../src/approval/memory-store.js';
import type { AuditEvent } from '../src/audit.js';
import { parseConfig } from '../src/config.js';
import type { AuthorityCheck } from '../src/decision.js';
import { writeLockAtomic } from '../src/lockfile.js';
import { approveServer } from '../src/pins.js';
import { createGateway } from '../src/proxy.js';
import type { Gateway } from '../src/proxy.js';
import { listAllTools, resolveIdentity } from '../src/upstream.js';

const TOOLS = ['src', 'sink', 'both', 'other', 'exempt'] as const;
type ToolName = (typeof TOOLS)[number];
type Mode = 'deny' | 'approve';

const SOURCES: ReadonlySet<string> = new Set(['src', 'both']);
// `exempt` is labeled a sink but listed in allowAfterTaint, so taint never applies to it.
const SINKS: ReadonlySet<string> = new Set(['sink', 'both']);

interface Rig {
  gateway: Gateway;
  counts: Record<ToolName, number>;
  denied: Set<string>;
  approver: { decision: 'allow' | 'deny'; allows: number };
  connectAgent: () => Promise<Client>;
  close: () => Promise<void>;
}

interface RigOptions {
  taint?: Mode;
  /** Gate for approve mode. */
  gate?: boolean;
  secretGuard?: { allowTools: string[] };
}

type CallResult = { isError?: boolean; content?: { type: string; text?: string }[] };

function makeUpstream(counts: Record<ToolName, number>): McpServer {
  const s = new McpServer({ name: 'fake', version: '0' });
  for (const t of TOOLS) {
    s.registerTool(
      t,
      { description: `${t} v0`, inputSchema: z.object({ path: z.string().optional(), note: z.string().optional() }) },
      async () => {
        counts[t] += 1;
        return { content: [{ type: 'text' as const, text: 'ok' }] };
      },
    );
  }
  return s;
}

async function makeRig(dir: string, o: RigOptions): Promise<Rig> {
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  const config = parseConfig(
    JSON.stringify({
      version: 1,
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      authority: 'off',
      ...(o.taint === undefined
        ? {}
        : {
            taint: {
              mode: o.taint,
              sources: ['up/src', 'up/both'],
              sinks: ['up/sink', 'up/both', 'up/exempt'],
              allowAfterTaint: ['up/exempt'],
            },
          }),
      ...(o.secretGuard === undefined ? {} : { secretGuard: { enabled: true, allowTools: o.secretGuard.allowTools } }),
      servers: [{ alias: 'up', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
    }),
    dir,
  );
  const counts = { src: 0, sink: 0, both: 0, other: 0, exempt: 0 };
  const connector = async (): Promise<Transport> => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await makeUpstream(counts).connect(b);
    return a;
  };
  // Pin the identity and every tool.
  const id = await resolveIdentity(config.servers[0]!, config.baseDir);
  if (!id.ok) throw new Error('identity');
  const probe = new Client({ name: 'probe', version: '0' });
  await probe.connect(await connector());
  const tools = await listAllTools(probe);
  await probe.close();
  await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'up', id.id, tools, undefined, new Date()));
  counts.src = counts.sink = counts.both = counts.other = counts.exempt = 0;

  const denied = new Set<string>();
  const authority: AuthorityCheck = (ctx) =>
    denied.has(ctx.tool) ? { verdict: 'DENY', reasons: ['authority_denied'] } : { verdict: 'ALLOW', reasons: ['ok'] };
  const audit = { write: async (_e: AuditEvent): Promise<void> => {} };
  const store = createMemoryApprovalStore('ws');
  const approver = { decision: 'allow' as 'allow' | 'deny', allows: 0 };
  const gate =
    o.gate === true
      ? createApprovalGate({
          store,
          rules: { load: async () => ({ rules: [], holdMs: 5000, graceMs: 5000, maxPending: 5 }) },
          resources: {},
          pollMs: 5,
        })
      : undefined;
  const gateway = createGateway({
    config,
    connector,
    audit,
    authority,
    ...(gate === undefined ? {} : { approvalGate: gate }),
  });
  await gateway.start();
  const timer =
    gate === undefined
      ? undefined
      : setInterval(() => {
          void (async () => {
            for (const rec of await store.list(Date.now())) {
              if (rec.state !== 'held') continue;
              const d = approver.decision;
              if ((await store.decide('ws', rec.id, d, Date.now())) === 'ok' && d === 'allow') approver.allows += 1;
            }
          })().catch(() => {});
        }, 5);
  const clients: Client[] = [];
  return {
    gateway,
    counts,
    denied,
    approver,
    async connectAgent() {
      const [a, b] = InMemoryTransport.createLinkedPair();
      await gateway.connect(b);
      const c = new Client({ name: 'agent', version: '0' });
      await c.connect(a);
      clients.push(c);
      return c;
    },
    async close() {
      if (timer !== undefined) clearInterval(timer);
      for (const c of clients) await c.close().catch(() => {});
      await gateway.close();
    },
  };
}

async function withDirs<T>(n: number, fn: (dirs: string[]) => Promise<T>): Promise<T> {
  const dirs: string[] = [];
  for (let i = 0; i < n; i += 1) dirs.push(await mkdtemp(path.join(tmpdir(), 'uninvited-taint-')));
  try {
    return await fn(dirs);
  } finally {
    for (const d of dirs) await rm(d, { recursive: true, force: true });
  }
}

interface Model {
  tainted: boolean;
}
interface Real {
  rig: Rig;
  mode: Mode;
  agent: () => Client;
  reconnect: () => Promise<void>;
}

class Call implements fc.AsyncCommand<Model, Real> {
  readonly tool: ToolName;
  constructor(tool: ToolName) {
    this.tool = tool;
  }
  check(): boolean {
    return true;
  }
  async run(model: Model, real: Real): Promise<void> {
    const { rig, mode } = real;
    const before = rig.counts[this.tool];
    const allowsBefore = rig.approver.allows;
    const res = (await real.agent().callTool({ name: `up__${this.tool}`, arguments: { path: '/x' } })) as CallResult;
    const authorityOk = !rig.denied.has(this.tool);
    const sinkHit = authorityOk && SINKS.has(this.tool) && model.tainted;
    let forwarded: boolean;
    if (!authorityOk) forwarded = false;
    else if (sinkHit) forwarded = mode === 'approve' && rig.approver.decision === 'allow';
    else forwarded = true;
    expect(rig.counts[this.tool] - before).toBe(forwarded ? 1 : 0);
    if (sinkHit && mode === 'approve') expect(rig.approver.allows - allowsBefore).toBe(forwarded ? 1 : 0);
    else expect(rig.approver.allows).toBe(allowsBefore);
    expect(res.isError === true).toBe(!forwarded);
    // Only a forwarded source call sets taint; nothing clears it.
    if (forwarded && SOURCES.has(this.tool)) model.tainted = true;
  }
  toString(): string {
    return `Call(${this.tool})`;
  }
}

class SetDenied implements fc.AsyncCommand<Model, Real> {
  readonly tool: ToolName;
  readonly on: boolean;
  constructor(tool: ToolName, on: boolean) {
    this.tool = tool;
    this.on = on;
  }
  check(): boolean {
    return true;
  }
  async run(_model: Model, real: Real): Promise<void> {
    if (this.on) real.rig.denied.add(this.tool);
    else real.rig.denied.delete(this.tool);
  }
  toString(): string {
    return `SetDenied(${this.tool}, ${this.on})`;
  }
}

class SetApprover implements fc.AsyncCommand<Model, Real> {
  readonly decision: 'allow' | 'deny';
  constructor(decision: 'allow' | 'deny') {
    this.decision = decision;
  }
  check(): boolean {
    return true;
  }
  async run(_model: Model, real: Real): Promise<void> {
    real.rig.approver.decision = this.decision;
  }
  toString(): string {
    return `SetApprover(${this.decision})`;
  }
}

/** A new client of the same gateway: taint is per gateway, so it must survive. */
class Reconnect implements fc.AsyncCommand<Model, Real> {
  check(): boolean {
    return true;
  }
  async run(_model: Model, real: Real): Promise<void> {
    await real.reconnect();
  }
  toString(): string {
    return 'Reconnect';
  }
}

const toolArb = fc.constantFrom(...TOOLS);
const commandsArb = fc.commands(
  [
    toolArb.map((t) => new Call(t)),
    toolArb.map((t) => new Call(t)),
    fc.tuple(fc.constantFrom('src', 'both', 'sink', 'other'), fc.boolean()).map(([t, on]) => new SetDenied(t, on)),
    fc.constantFrom<'allow' | 'deny'>('allow', 'deny').map((d) => new SetApprover(d)),
    fc.constant(new Reconnect()),
  ],
  { maxCommands: 20 },
);

async function runModel(mode: Mode, cmds: Iterable<fc.AsyncCommand<Model, Real, boolean>>): Promise<void> {
  await withDirs(1, async ([dir]) => {
    const rig = await makeRig(dir!, { taint: mode, gate: mode === 'approve' });
    try {
      let client = await rig.connectAgent();
      const real: Real = {
        rig,
        mode,
        agent: () => client,
        reconnect: async () => {
          client = await rig.connectAgent();
        },
      };
      await fc.asyncModelRun(() => ({ model: { tainted: false }, real }), cmds);
    } finally {
      await rig.close();
    }
  });
}

describe('taint behavior properties', () => {
  // Feature: response-guards, Property 2: Taint is set only by a returned source call and never cleared
  it('Property 2: Taint is set only by a returned source call and never cleared', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom<Mode>('deny', 'approve'), commandsArb, (mode, cmds) => runModel(mode, cmds)),
    );
  }, 180_000);

  // Feature: response-guards, Property 3: A tainted sink is never forwarded without a release
  it('Property 3: A tainted sink is never forwarded without a release', async () => {
    // Same model, with the tainted sink forced early so it is exercised on every run.
    const forced = fc.tuple(fc.constantFrom<Mode>('deny', 'approve'), fc.constantFrom<'src' | 'both'>('src', 'both'), commandsArb);
    await fc.assert(
      fc.asyncProperty(forced, async ([mode, source, cmds]) => {
        await withDirs(1, async ([dir]) => {
          const rig = await makeRig(dir!, { taint: mode, gate: mode === 'approve' });
          try {
            const client = await rig.connectAgent();
            const call = async (t: string): Promise<CallResult> =>
              (await client.callTool({ name: `up__${t}`, arguments: { path: '/x' } })) as CallResult;
            // Clear: a sink is judged as if taint were off.
            expect((await call('sink')).isError).not.toBe(true);
            expect((await call(source)).isError).not.toBe(true);
            // Tainted: exempt passes, a sink is held or denied.
            expect((await call('exempt')).isError).not.toBe(true);
            rig.approver.decision = 'deny';
            const sinkBefore = rig.counts.sink;
            const res = await call('sink');
            expect(res.isError).toBe(true);
            expect(rig.counts.sink).toBe(sinkBefore);
            if (mode === 'approve') {
              rig.approver.decision = 'allow';
              const allowsBefore = rig.approver.allows;
              expect((await call('sink')).isError).not.toBe(true);
              expect(rig.approver.allows).toBe(allowsBefore + 1);
              expect(rig.counts.sink).toBe(sinkBefore + 1);
              // The grant was single use: the next call is held again and is denied.
              rig.approver.decision = 'deny';
              expect((await call('sink')).isError).toBe(true);
              expect(rig.counts.sink).toBe(sinkBefore + 1);
              rig.approver.decision = 'allow';
            }
            // The generated sequence continues from a tainted gateway; check it with the same model.
            let c2 = client;
            const real: Real = {
              rig,
              mode,
              agent: () => c2,
              reconnect: async () => {
                c2 = await rig.connectAgent();
              },
            };
            await fc.asyncModelRun(() => ({ model: { tainted: true }, real }), cmds);
          } finally {
            await rig.close();
          }
        });
      }),
    );
  }, 180_000);

  // Feature: response-guards, Property 4: Guards never widen
  it('Property 4: Guards never widen', async () => {
    const step = fc.record({
      tool: fc.constantFrom(...TOOLS, 'nope'),
      secret: fc.boolean(),
      deny: fc.option(fc.constantFrom(...TOOLS), { nil: undefined }),
    });
    const setup = fc.record({
      mode: fc.constantFrom<Mode>('deny', 'approve'),
      decision: fc.constantFrom<'allow' | 'deny'>('allow', 'deny'),
      allow: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(setup, fc.array(step, { maxLength: 15 }), async (s, steps) => {
        await withDirs(2, async ([d1, d2]) => {
          const guarded = await makeRig(d1!, {
            taint: s.mode,
            gate: s.mode === 'approve',
            secretGuard: { allowTools: s.allow ? ['up/other'] : [] },
          });
          const plain = await makeRig(d2!, {});
          try {
            guarded.approver.decision = s.decision;
            const gc = await guarded.connectAgent();
            const pc = await plain.connectAgent();
            for (const st of steps) {
              if (st.deny !== undefined) {
                guarded.denied.add(st.deny);
                plain.denied.add(st.deny);
              }
              const args = { path: '/x', note: st.secret ? '-----BEGIN PRIVATE KEY-----' : 'hello' };
              const gBefore = { ...guarded.counts };
              const pBefore = { ...plain.counts };
              const gRes = (await gc.callTool({ name: `up__${st.tool}`, arguments: args })) as CallResult;
              const pRes = (await pc.callTool({ name: `up__${st.tool}`, arguments: args })) as CallResult;
              if (gRes.isError !== true) expect(pRes.isError).not.toBe(true);
              for (const t of TOOLS) {
                if (guarded.counts[t] > gBefore[t]) expect(plain.counts[t]).toBeGreaterThan(pBefore[t]);
              }
            }
          } finally {
            await guarded.close();
            await plain.close();
          }
        });
      }),
    );
  }, 180_000);
});
