import { describe, expect, it } from 'vitest';
import { createApprovalGate } from '../../src/approval/gate.js';
import { createMemoryApprovalStore } from '../../src/approval/memory-store.js';
import type { ApprovalSettings, ApprovalStore, GateResult } from '../../src/approval/types.js';
import type { AuditEvent } from '../../src/audit.js';
import type { CallContext } from '../../src/decision.js';
import type { GatewayEvent } from '../../src/events.js';

const SECRET = 'hunter2-very-secret-value';
const resources = { files: { read: { arg: 'path' } } };
const base: ApprovalSettings = { rules: [{ tool: 'files/read', resourcePrefix: '/hr/' }], holdMs: 1000, graceMs: 5000, maxPending: 2 };
const ctxOf = (path: string, extra: Record<string, unknown> = {}): CallContext => ({
  alias: 'files',
  tool: 'read',
  args: { path, note: SECRET, ...extra },
  fingerprint: 'fp1',
});
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

function setup(opts: { settings?: ApprovalSettings; store?: ApprovalStore; rulesFail?: boolean } = {}) {
  let t = 1_000_000;
  const store = opts.store ?? createMemoryApprovalStore('ws');
  const events: GatewayEvent[] = [];
  const lines: AuditEvent[] = [];
  const gate = createApprovalGate({
    store,
    resources,
    rules: { load: async () => (opts.rulesFail === true ? Promise.reject(new Error('x')) : (opts.settings ?? base)) },
    events: { emit: (e) => void events.push(e) },
    audit: { write: async (e) => void lines.push(e) },
    now: () => t,
    sleep: async (ms) => {
      await tick();
      t += ms;
    },
    pollMs: 250,
  });
  return { gate, store, events, lines, advance: (ms: number) => void (t += ms), now: () => t };
}

async function pendingId(store: ApprovalStore, now: number): Promise<string> {
  await tick();
  const [r] = await store.list(now);
  if (r === undefined) throw new Error('no pending request');
  return r.id;
}

describe('approval gate', () => {
  it('adds no wait and no request when no rule matches', async () => {
    const { gate, store, events } = setup();
    expect(await gate.check(ctxOf('/case/42/a'))).toEqual({ kind: 'none' });
    expect(await store.list(0)).toEqual([]);
    expect(events).toEqual([]);
  });

  it('holds, then releases once on Allow, with events and audit lines free of values', async () => {
    const { gate, store, events, lines, now } = setup();
    const p = gate.check(ctxOf('/hr/x'));
    const id = await pendingId(store, now());
    expect(await store.decide('ws', id, 'allow', now())).toBe('ok');
    expect(await p).toEqual({ kind: 'release', id, fingerprint: 'fp1' });
    expect(events.map((e) => e.kind)).toEqual(['approval_requested', 'approval_allowed']);
    expect(lines.map((l) => l.approvalState)).toEqual(['requested', 'released']);
    expect(await store.list(now())).toEqual([]);
    const text = JSON.stringify([events, lines]);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('/hr/x');
  });

  it('denies with approval_denied on Deny and removes the request', async () => {
    const { gate, store, events, now } = setup();
    const p = gate.check(ctxOf('/hr/x'));
    const id = await pendingId(store, now());
    await store.decide('ws', id, 'deny', now());
    expect(await p).toEqual({ kind: 'deny', reason: 'approval_denied', id });
    expect(await store.list(now())).toEqual([]);
    expect(events.at(-1)).toMatchObject({ kind: 'approval_denied', reason: 'approval_denied' });
  });

  it('times out, keeps the request lapsed, and a later Allow releases the identical retry once', async () => {
    const { gate, store, now } = setup();
    const r1 = await gate.check(ctxOf('/hr/x'));
    expect(r1).toMatchObject({ kind: 'deny', reason: 'approval_timeout' });
    const [rec] = await store.list(now());
    expect(rec?.state).toBe('lapsed');
    expect(await store.decide('ws', rec!.id, 'allow', now())).toBe('ok');
    expect(await gate.check(ctxOf('/hr/x'))).toEqual({ kind: 'release', id: rec!.id, fingerprint: 'fp1' });
    // the grant is gone: the same call needs a new request
    const r3 = await gate.check(ctxOf('/hr/x'));
    expect(r3).toMatchObject({ kind: 'deny', reason: 'approval_timeout' });
    expect((r3 as { id: string }).id).not.toBe(rec!.id);
  });

  it('does not use a grant for a call that differs in arguments or resource', async () => {
    const { gate, store, now } = setup();
    await gate.check(ctxOf('/hr/x'));
    const [rec] = await store.list(now());
    await store.decide('ws', rec!.id, 'allow', now());
    const other = await gate.check(ctxOf('/hr/x', { extra: 1 }));
    expect(other).toMatchObject({ kind: 'deny', reason: 'approval_timeout' });
    expect((other as { id: string }).id).not.toBe(rec!.id);
    const otherPath = await gate.check(ctxOf('/hr/y'));
    expect((otherPath as { id: string }).id).not.toBe(rec!.id);
  });

  it('reuses a lapsed request for an identical call', async () => {
    const { gate, store, now } = setup({ settings: { ...base, maxPending: 1 } });
    const a = (await gate.check(ctxOf('/hr/x'))) as { id: string };
    const b = (await gate.check(ctxOf('/hr/x'))) as { id: string };
    expect(b.id).toBe(a.id);
    expect(await store.list(now())).toHaveLength(1);
  });

  it('denies with approval_queue_full and creates no request', async () => {
    const { gate, store, now } = setup({ settings: { ...base, maxPending: 1 } });
    await gate.check(ctxOf('/hr/a'));
    const r = await gate.check(ctxOf('/hr/b'));
    expect(r).toEqual({ kind: 'deny', reason: 'approval_queue_full' });
    expect(await store.list(now())).toHaveLength(1);
  });

  it('lapses after graceMs: a late Allow is not_found and the call makes a new request', async () => {
    const { gate, store, advance, now } = setup();
    const a = (await gate.check(ctxOf('/hr/x'))) as { id: string };
    advance(6000);
    expect(await store.decide('ws', a.id, 'allow', now())).toBe('not_found');
    const b = (await gate.check(ctxOf('/hr/x'))) as { id: string };
    expect(b.id).not.toBe(a.id);
  });

  it('denies and lapses on abort', async () => {
    const { gate, store, lines, now } = setup();
    const ac = new AbortController();
    const p = gate.check(ctxOf('/hr/x'), ac.signal);
    await pendingId(store, now());
    ac.abort();
    expect(await p).toMatchObject({ kind: 'deny', reason: 'approval_aborted' });
    expect((await store.list(now()))[0]?.state).toBe('lapsed');
    expect(lines.at(-1)?.approvalState).toBe('aborted');
    expect(await gate.check(ctxOf('/hr/z'), ac.signal)).toEqual({ kind: 'deny', reason: 'approval_aborted' });
  });

  it('denies every held call on close and clears requests', async () => {
    const { gate, store, now } = setup();
    const p = gate.check(ctxOf('/hr/x'));
    await pendingId(store, now());
    await gate.close();
    expect(await p).toMatchObject({ kind: 'deny', reason: 'approval_unavailable' });
    expect(await store.list(now())).toEqual([]);
    expect(await gate.check(ctxOf('/hr/x'))).toEqual({ kind: 'deny', reason: 'approval_unavailable' });
  });

  it('denies when the rules source fails', async () => {
    const { gate } = setup({ rulesFail: true });
    expect(await gate.check(ctxOf('/hr/x'))).toEqual({ kind: 'deny', reason: 'approval_unavailable' });
  });

  it('denies when the store fails', async () => {
    const real = createMemoryApprovalStore('ws');
    const broken: ApprovalStore = { ...real, create: () => Promise.reject(new Error('x')) };
    expect(await setup({ store: broken }).gate.check(ctxOf('/hr/x'))).toEqual({ kind: 'deny', reason: 'approval_unavailable' });
    const broken2: ApprovalStore = { ...real, decision: () => Promise.reject(new Error('x')) };
    const r: GateResult = await setup({ store: broken2 }).gate.check(ctxOf('/hr/x'));
    expect(r).toMatchObject({ kind: 'deny', reason: 'approval_unavailable' });
  });

  it('treats an unreadable resource as matching a prefix rule', async () => {
    const { gate } = setup();
    const r = await gate.check({ alias: 'files', tool: 'read', args: {}, fingerprint: 'fp1' });
    expect(r.kind).toBe('deny');
  });
});
