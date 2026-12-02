import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { afterEach, describe, expect, it } from 'vitest';
import * as z from 'zod/v4';
import { createApprovalGate } from '../src/approval/gate.js';
import { createMemoryApprovalStore } from '../src/approval/memory-store.js';
import type { AuditEvent } from '../src/audit.js';
import { parseConfig } from '../src/config.js';
import { writeLockAtomic } from '../src/lockfile.js';
import { approveServer } from '../src/pins.js';
import { createGateway } from '../src/proxy.js';
import { listAllTools, resolveIdentity } from '../src/upstream.js';

const SECRET_ARG = 'private-note-value-12345';

type CallResult = { isError?: boolean; content?: { type: string; text?: string }[] };

interface Rig {
  counts: { src: number; sink: number };
  lines: AuditEvent[];
  connectAgent: () => Promise<Client>;
  close: () => Promise<void>;
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

async function makeRig(mode: 'deny' | 'approve', withGate: boolean): Promise<Rig> {
  const dir = await mkdtemp(path.join(tmpdir(), 'uninvited-taint-unit-'));
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  const config = parseConfig(
    JSON.stringify({
      version: 1,
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      authority: 'off',
      taint: { mode, sources: ['up/src'], sinks: ['up/sink'] },
      servers: [{ alias: 'up', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
    }),
    dir,
  );
  const counts = { src: 0, sink: 0 };
  const connector = async (): Promise<Transport> => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const s = new McpServer({ name: 'fake', version: '0' });
    for (const t of ['src', 'sink'] as const) {
      s.registerTool(t, { description: `${t} v0`, inputSchema: z.object({ note: z.string().optional() }) }, async () => {
        counts[t] += 1;
        return { content: [{ type: 'text' as const, text: 'ok' }] };
      });
    }
    await s.connect(b);
    return a;
  };
  const id = await resolveIdentity(config.servers[0]!, config.baseDir);
  if (!id.ok) throw new Error('identity');
  const probe = new Client({ name: 'probe', version: '0' });
  await probe.connect(await connector());
  const tools = await listAllTools(probe);
  await probe.close();
  await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'up', id.id, tools, undefined, new Date()));
  counts.src = counts.sink = 0;

  const lines: AuditEvent[] = [];
  const audit = { write: async (e: AuditEvent): Promise<void> => void lines.push(e) };
  const store = createMemoryApprovalStore('ws');
  const gate = withGate
    ? createApprovalGate({
        store,
        rules: { load: async () => ({ rules: [], holdMs: 5000, graceMs: 5000, maxPending: 5 }) },
        resources: {},
        audit,
        pollMs: 5,
      })
    : undefined;
  const gateway = createGateway({ config, connector, audit, ...(gate === undefined ? {} : { approvalGate: gate }) });
  await gateway.start();
  // Auto-approver: allows every held request.
  const timer = setInterval(() => {
    void (async () => {
      for (const rec of await store.list(Date.now())) if (rec.state === 'held') await store.decide('ws', rec.id, 'allow', Date.now());
    })().catch(() => {});
  }, 5);
  const clients: Client[] = [];
  const rig: Rig = {
    counts,
    lines,
    async connectAgent() {
      const [a, b] = InMemoryTransport.createLinkedPair();
      await gateway.connect(b);
      const c = new Client({ name: 'agent', version: '0' });
      await c.connect(a);
      clients.push(c);
      return c;
    },
    async close() {
      clearInterval(timer);
      for (const c of clients) await c.close().catch(() => {});
      await gateway.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
  cleanups.push(() => rig.close());
  return rig;
}

const call = async (c: Client, tool: string): Promise<CallResult> =>
  (await c.callTool({ name: `up__${tool}`, arguments: { note: SECRET_ARG } })) as CallResult;

describe('taint behavior examples', () => {
  it('records taint_hold on the request audit line without argument values (2.7)', async () => {
    const rig = await makeRig('approve', true);
    const c = await rig.connectAgent();
    expect((await call(c, 'sink')).isError).not.toBe(true); // clear: no hold
    expect(rig.lines.some((l) => l.approvalState === 'requested')).toBe(false);
    expect((await call(c, 'src')).isError).not.toBe(true);
    expect((await call(c, 'sink')).isError).not.toBe(true); // held, auto-allowed
    const requested = rig.lines.filter((l) => l.approvalState === 'requested');
    expect(requested).toHaveLength(1);
    expect(requested[0]).toMatchObject({ alias: 'up', tool: 'sink', reasons: ['taint_hold'] });
    expect(JSON.stringify(rig.lines)).not.toContain(SECRET_ARG);
    expect(rig.counts.sink).toBe(2);
  });

  it('denies a tainted sink with approval_unavailable when approve mode has no gate (2.8)', async () => {
    const rig = await makeRig('approve', false);
    const c = await rig.connectAgent();
    await call(c, 'src');
    const res = await call(c, 'sink');
    expect(res.isError).toBe(true);
    expect(res.content?.[0]?.text).toContain('approval is unavailable');
    expect(rig.counts.sink).toBe(0);
    const last = rig.lines.filter((l) => l.kind === 'call' && l.tool === 'sink').at(-1);
    expect(last).toMatchObject({ verdict: 'DENY', reasons: ['approval_unavailable'] });
  });

  it('denies a tainted sink in deny mode with taint_sink_denied', async () => {
    const rig = await makeRig('deny', false);
    const c = await rig.connectAgent();
    await call(c, 'src');
    const res = await call(c, 'sink');
    expect(res.isError).toBe(true);
    expect(rig.counts.sink).toBe(0);
    expect(rig.lines.filter((l) => l.tool === 'sink').at(-1)).toMatchObject({ reasons: ['taint_sink_denied'] });
  });

  it('keeps taint separate for two gateways (2.14)', async () => {
    const a = await makeRig('deny', false);
    const b = await makeRig('deny', false);
    const ca = await a.connectAgent();
    const cb = await b.connectAgent();
    await call(ca, 'src');
    expect((await call(ca, 'sink')).isError).toBe(true);
    expect((await call(cb, 'sink')).isError).not.toBe(true);
    expect(b.counts.sink).toBe(1);
  });

  it('shares taint between two clients of one gateway (2.15)', async () => {
    const rig = await makeRig('deny', false);
    const c1 = await rig.connectAgent();
    const c2 = await rig.connectAgent();
    await call(c1, 'src');
    expect((await call(c2, 'sink')).isError).toBe(true);
    expect(rig.counts.sink).toBe(0);
  });
});
