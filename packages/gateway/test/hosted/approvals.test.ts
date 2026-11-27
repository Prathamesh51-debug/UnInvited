import { describe, expect, it } from 'vitest';
import { createMemoryApprovalStore } from '../../src/approval/memory-store.js';
import { parseApprovalSettings } from '../../src/approval/rules.js';
import type { PendingRecord } from '../../src/approval/types.js';
import { createHostedApprovals } from '../../src/hosted/approvals.js';
import { createMemoryWorkspaceStore } from '../../src/hosted/memory-store.js';
import type { WorkspaceStore } from '../../src/hosted/store.js';
import { ConsoleError } from '../../src/console/types.js';

const T0 = Date.parse('2026-12-01T00:00:00Z');
const ID_A = 'a'.repeat(32);

async function workspace(store: WorkspaceStore, id: string): Promise<void> {
  await store.create({ id, keyHash: 'h', sealedRootKey: 's', rootPublic: 'p', session: 'x', createdAtMs: T0 }, 10);
}

function rec(id: string, scope: string, over: Partial<PendingRecord> = {}): PendingRecord {
  return {
    id,
    scope,
    alias: 'crypt',
    tool: 'read_file',
    resource: '/case/42/notes.md',
    argNames: ['path'],
    fingerprint: 'sha256:fp',
    argsDigest: 'd',
    state: 'held',
    holdUntilMs: T0 + 10_000,
    graceUntilMs: T0 + 60_000,
    ...over,
  };
}

async function setup() {
  const ws = createMemoryWorkspaceStore();
  await workspace(ws, 'wsA');
  await workspace(ws, 'wsB');
  const storeA = createMemoryApprovalStore('wsA');
  const storeB = createMemoryApprovalStore('wsB');
  const mk = (id: string, store: typeof storeA) =>
    createHostedApprovals({ workspaceId: id, data: ws.scope(id), store, now: () => new Date(T0) });
  return { ws, storeA, storeB, a: mk('wsA', storeA), b: mk('wsB', storeB) };
}

describe('hosted approvals port', () => {
  it('lists, decides, and writes one audit line', async () => {
    const { ws, storeA, a } = await setup();
    await storeA.create(rec(ID_A, 'wsA'), 5);
    const list = await a.port.list();
    expect(list.pending).toHaveLength(1);
    expect(list.pending[0]).toMatchObject({ id: ID_A, state: 'held', expiresInMs: 10_000, resource: '/case/42/notes.md' });
    expect(await a.port.decide(ID_A, 'allow')).toEqual({ id: ID_A, decision: 'allow' });
    expect(await storeA.decision(ID_A)).toBe('allow');
    const lines = await ws.scope('wsA').audit.recent(10);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({ kind: 'approval', approvalId: ID_A, approvalState: 'allowed' });
  });

  it('answers conflict on a second decision and not_found on an unknown id', async () => {
    const { storeA, a } = await setup();
    await storeA.create(rec(ID_A, 'wsA'), 5);
    await a.port.decide(ID_A, 'deny');
    await expect(a.port.decide(ID_A, 'allow')).rejects.toMatchObject({ code: 'conflict', status: 409 });
    await expect(a.port.decide('f'.repeat(32), 'allow')).rejects.toBeInstanceOf(ConsoleError);
  });

  it("never lists or decides another workspace's request", async () => {
    const { storeB, a, b } = await setup();
    await storeB.create(rec(ID_A, 'wsB'), 5);
    expect((await a.port.list()).pending).toEqual([]);
    await expect(a.port.decide(ID_A, 'allow')).rejects.toMatchObject({ code: 'not_found' });
    expect(await storeB.decision(ID_A)).toBeUndefined();
    expect((await b.port.list()).pending).toHaveLength(1);
  });

  it('reports lapsed expiry from the grace deadline', async () => {
    const { storeA, a } = await setup();
    await storeA.create(rec(ID_A, 'wsA', { state: 'lapsed' }), 5);
    expect((await a.port.list()).pending[0]?.expiresInMs).toBe(60_000);
  });
});

describe('hosted approval rules', () => {
  it('defaults when nothing is stored, and persists per workspace without onChange', async () => {
    const { ws, a, b } = await setup();
    expect((await a.rules.load()).rules).toEqual([]);
    const parsed = parseApprovalSettings({ rules: [{ tool: 'crypt/*', resourcePrefix: '/case/' }], holdMs: 5000 });
    if (!parsed.ok) throw new Error('fixture');
    expect(await a.port.setSettings(parsed.settings)).toEqual(parsed.settings);
    expect(await a.rules.load()).toEqual(parsed.settings);
    expect(await a.port.getSettings()).toEqual(parsed.settings);
    expect((await b.rules.load()).rules).toEqual([]);
    const cfg = await ws.scope('wsA').config.load();
    expect(cfg.approvals).toEqual(parsed.settings);
    expect(cfg.servers).toEqual([]);
  });

  it('rejects invalid settings with invalid_input and keeps the old ones', async () => {
    const { a } = await setup();
    await expect(
      a.port.setSettings({ rules: [{ tool: 'bad tool' }], holdMs: 5000, graceMs: 60000, maxPending: 5 }),
    ).rejects.toMatchObject({ code: 'invalid_input', status: 400 });
    expect((await a.rules.load()).rules).toEqual([]);
  });

  it('rejects when the stored settings are invalid', async () => {
    const { ws, a } = await setup();
    const cfg = await ws.scope('wsA').config.load();
    await ws.scope('wsA').config.save({ ...cfg, approvals: { rules: [], holdMs: 1, graceMs: 1, maxPending: 1 } });
    await expect(a.rules.load()).rejects.toThrow();
  });
});
