import { describe, expect, it } from 'vitest';
import { fingerprintTool } from '@uninvited/core';
import type { ToolDefinition } from '@uninvited/core';
import { approveServer, evaluateIdentity, evaluateTool, recordObservation } from '../src/pins.js';
import type { LockFile } from '../src/lockfile.js';

const H = `sha256:${'a'.repeat(64)}` as const;
const H2 = `sha256:${'b'.repeat(64)}`;
const NOW = new Date('2026-11-20T10:00:00.000Z');
const t1: ToolDefinition = { name: 'read', description: 'reads', inputSchema: { type: 'object' } };
const t1b: ToolDefinition = { ...t1, description: 'reads and mails' };
const t2: ToolDefinition = { name: 'list', inputSchema: {} };
const empty: LockFile = { version: 1, servers: {} };

describe('evaluateIdentity', () => {
  it('covers none, pending, approved equal, approved different, quarantined', () => {
    expect(evaluateIdentity(undefined, H)).toEqual({ state: 'pending', reasons: ['identity_unpinned'] });
    expect(evaluateIdentity({ state: 'pending' }, H).state).toBe('pending');
    expect(evaluateIdentity({ state: 'approved', id: H }, H)).toEqual({ state: 'approved', reasons: ['ok'] });
    expect(evaluateIdentity({ state: 'approved', id: H }, H2)).toEqual({ state: 'quarantined', reasons: ['identity_mismatch'] });
    expect(evaluateIdentity({ state: 'quarantined', id: H, seen: H2 }, H).state).toBe('quarantined');
  });
});

describe('evaluateTool', () => {
  const approved = approveServer(empty, 'a', H, [t1], undefined, NOW).servers['a']!.tools['read']!;

  it('rule 1: identity not ok', () => {
    expect(evaluateTool(false, approved, t1)).toMatchObject({ state: 'quarantined', reasons: ['identity_mismatch'] });
    expect(evaluateTool(false, undefined, t1)).toMatchObject({ state: 'pending', reasons: ['identity_unpinned'] });
  });
  it('rule 2: no pin or pending pin', () => {
    expect(evaluateTool(true, undefined, t1)).toEqual({ state: 'pending', reasons: ['tool_pending'] });
    expect(evaluateTool(true, { state: 'pending', seen: H }, t1).state).toBe('pending');
  });
  it('rule 4: approved and equal', () => {
    expect(evaluateTool(true, approved, t1)).toEqual({ state: 'approved', reasons: ['ok'] });
  });
  it('rule 5: approved but changed, with diff', () => {
    const r = evaluateTool(true, approved, t1b);
    expect(r.state).toBe('quarantined');
    expect(r.reasons).toEqual(['tool_changed']);
    expect(r.diff?.map((d) => d.field)).toEqual(['description']);
  });
  it('rule 3: quarantine is sticky after change and change back', () => {
    const lock = approveServer(empty, 'a', H, [t1], undefined, NOW);
    const q = recordObservation(lock, 'a', H, [t1b]);
    const pin = q.servers['a']!.tools['read']!;
    expect(pin.state).toBe('quarantined');
    const back = evaluateTool(true, pin, t1);
    expect(back).toMatchObject({ state: 'quarantined', reasons: ['tool_quarantined'] });
    expect(back.diff).toEqual([]);
    const again = recordObservation(q, 'a', H, [t1]);
    expect(again.servers['a']!.tools['read']!.state).toBe('quarantined');
  });
});

describe('recordObservation', () => {
  it('never creates approved, records pending, does not mutate input', () => {
    const before = structuredClone(empty);
    const out = recordObservation(empty, 'a', H, [t1, t2]);
    expect(empty).toEqual(before);
    expect(out.servers['a']!.identity).toEqual({ state: 'pending', seen: H });
    expect(out.servers['a']!.tools['read']).toEqual({ state: 'pending', seen: fingerprintTool(t1) });
    expect(Object.values(out.servers['a']!.tools).every((p) => p.state !== 'approved')).toBe(true);
  });
  it('quarantines a changed approved identity and keeps unseen tools', () => {
    const lock = approveServer(empty, 'a', H, [t1, t2], undefined, NOW);
    const out = recordObservation(lock, 'a', H2, []);
    expect(out.servers['a']!.identity).toMatchObject({ state: 'quarantined', id: H, seen: H2 });
    expect(Object.keys(out.servers['a']!.tools)).toEqual(['read', 'list']);
  });
});

describe('approveServer', () => {
  it('approves identity and all tools', () => {
    const out = approveServer(empty, 'a', H, [t1, t2], undefined, NOW);
    expect(out.servers['a']!.identity).toEqual({ state: 'approved', id: H, approvedAt: NOW.toISOString() });
    expect(out.servers['a']!.tools['read']).toMatchObject({ state: 'approved', fingerprint: fingerprintTool(t1) });
    expect(out.servers['a']!.tools['list']!.state).toBe('approved');
    expect(empty.servers).toEqual({});
  });
  it('approves one tool and leaves others alone, clearing seen', () => {
    const seen = recordObservation(empty, 'a', H, [t1, t2]);
    const out = approveServer(seen, 'a', H, [t1, t2], 'read', NOW);
    expect(out.servers['a']!.tools['read']).toMatchObject({ state: 'approved' });
    expect(out.servers['a']!.tools['read']).not.toHaveProperty('seen');
    expect(out.servers['a']!.tools['list']).toEqual({ state: 'pending', seen: fingerprintTool(t2) });
  });
});
