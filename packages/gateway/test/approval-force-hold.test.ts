import { describe, expect, it } from 'vitest';
import { createApprovalGate } from '../src/approval/gate.js';
import { createMemoryApprovalStore } from '../src/approval/memory-store.js';
import type { ApprovalSettings } from '../src/approval/types.js';
import type { AuditEvent } from '../src/audit.js';
import type { CallContext } from '../src/decision.js';
import type { GatewayEvent } from '../src/events.js';

const SECRET = 'hunter2-very-secret-value';
const settings: ApprovalSettings = { rules: [], holdMs: 1000, graceMs: 5000, maxPending: 5 };
const ctx: CallContext = { alias: 'mail', tool: 'send', args: { to: SECRET }, fingerprint: 'fp1' };
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

function setup() {
  let t = 1_000_000;
  const store = createMemoryApprovalStore('ws');
  const events: GatewayEvent[] = [];
  const lines: AuditEvent[] = [];
  const gate = createApprovalGate({
    store,
    resources: {},
    rules: { load: async () => settings },
    events: { emit: (e) => void events.push(e) },
    audit: { write: async (e) => void lines.push(e) },
    now: () => t,
    sleep: async (ms) => {
      await tick();
      t += ms;
    },
    pollMs: 250,
  });
  return { gate, store, events, lines, now: () => t };
}

describe('approval gate forceHold', () => {
  it('returns none without forceHold when no rule matches', async () => {
    const { gate, store } = setup();
    expect(await gate.check(ctx)).toEqual({ kind: 'none' });
    expect(await gate.check(ctx, undefined, {})).toEqual({ kind: 'none' });
    expect(await store.list(0)).toEqual([]);
  });

  it('holds, records taint_hold on request line and event, and releases once', async () => {
    const { gate, store, events, lines, now } = setup();
    const p = gate.check(ctx, undefined, { forceHold: true });
    await tick();
    const [rec] = await store.list(now());
    expect(rec).toMatchObject({ alias: 'mail', tool: 'send', state: 'held', fingerprint: 'fp1' });
    expect(rec?.preview).toBeUndefined();
    expect(rec!.holdUntilMs - now()).toBe(15_000);
    expect(await store.decide('ws', rec!.id, 'allow', now())).toBe('ok');
    expect(await p).toEqual({ kind: 'release', id: rec!.id, fingerprint: 'fp1' });
    expect(events[0]).toMatchObject({ kind: 'approval_requested', reason: 'taint_hold' });
    expect(lines[0]).toMatchObject({ approvalState: 'requested', reasons: ['taint_hold'] });
    expect(events[1]?.reason).toBeUndefined();
    expect(JSON.stringify([events, lines])).not.toContain(SECRET);
    // single use: the grant is gone
    const again = gate.check(ctx, undefined, { forceHold: true });
    await tick();
    expect(await store.list(now())).toHaveLength(1);
    await store.decide('ws', (await store.list(now()))[0]!.id, 'deny', now());
    expect(await again).toMatchObject({ kind: 'deny', reason: 'approval_denied' });
  });

  it('times out with approval_timeout when nobody decides', async () => {
    const { gate } = setup();
    expect(await gate.check(ctx, undefined, { forceHold: true })).toMatchObject({
      kind: 'deny',
      reason: 'approval_timeout',
    });
  });
});
