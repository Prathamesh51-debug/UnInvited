import { describe, expect, it } from 'vitest';
import type { ReasonCode } from '../../src/decision.js';
import type { GatewayEvent, GatewayEventKind } from '../../src/events.js';
import { classifyEvent } from '../../src/webhooks/classify.js';
import type { WebhookEventType } from '../../src/webhooks/types.js';

const reasons: (ReasonCode | undefined)[] = [
  undefined,
  'ok',
  'identity_mismatch',
  'identity_unpinned',
  'tool_changed',
  'tool_quarantined',
  'tool_pending',
  'authority_denied',
  'approval_denied',
];

const kinds: GatewayEventKind[] = [
  'call_allowed',
  'call_denied',
  'tool_quarantined',
  'tool_list_changed',
  'upstream_connected',
  'upstream_failed',
  'invitation_used',
  'approval_requested',
  'approval_allowed',
  'approval_denied',
];

function ev(kind: GatewayEventKind, reason?: ReasonCode): GatewayEvent {
  return reason === undefined
    ? { kind, ts: '2026-11-20T00:00:00.000Z' }
    : { kind, ts: '2026-11-20T00:00:00.000Z', reason };
}

function expected(kind: GatewayEventKind, reason?: ReasonCode): WebhookEventType[] {
  if (kind === 'tool_quarantined') {
    const out: WebhookEventType[] = ['tool_quarantined'];
    if (reason === 'tool_changed') out.push('tool_changed');
    if (reason === 'identity_mismatch') out.push('identity_changed');
    return out;
  }
  if (kind === 'call_denied') {
    const out: WebhookEventType[] = ['call_denied'];
    if (reason === 'identity_mismatch') out.push('identity_changed');
    return out;
  }
  return [];
}

describe('classifyEvent', () => {
  it('maps tool_quarantined by reason', () => {
    expect(classifyEvent(ev('tool_quarantined', 'tool_changed'))).toEqual(
      new Set(['tool_quarantined', 'tool_changed']),
    );
    expect(classifyEvent(ev('tool_quarantined', 'identity_mismatch'))).toEqual(
      new Set(['tool_quarantined', 'identity_changed']),
    );
    expect(classifyEvent(ev('tool_quarantined', 'tool_pending'))).toEqual(new Set(['tool_quarantined']));
    expect(classifyEvent(ev('tool_quarantined'))).toEqual(new Set(['tool_quarantined']));
  });

  it('maps call_denied by reason', () => {
    expect(classifyEvent(ev('call_denied', 'identity_mismatch'))).toEqual(
      new Set(['call_denied', 'identity_changed']),
    );
    expect(classifyEvent(ev('call_denied', 'tool_changed'))).toEqual(new Set(['call_denied']));
    expect(classifyEvent(ev('call_denied', 'authority_denied'))).toEqual(new Set(['call_denied']));
    expect(classifyEvent(ev('call_denied'))).toEqual(new Set(['call_denied']));
  });

  it('maps approval_* kinds to the empty set for every reason', () => {
    for (const kind of ['approval_requested', 'approval_allowed', 'approval_denied'] as const) {
      for (const reason of reasons) {
        expect(classifyEvent(ev(kind, reason)).size).toBe(0);
      }
    }
  });

  it('matches the design table for every kind and reason combination', () => {
    for (const kind of kinds) {
      for (const reason of reasons) {
        expect([...classifyEvent(ev(kind, reason))].sort()).toEqual(expected(kind, reason).sort());
      }
    }
  });

  it('maps non-participating kinds to the empty set', () => {
    for (const kind of kinds.filter((k) => expected(k).length === 0)) {
      expect(classifyEvent(ev(kind, 'identity_mismatch')).size).toBe(0);
    }
  });

  it('is pure: repeated calls agree, the input is not mutated, and results are fresh sets', () => {
    const e = ev('call_denied', 'identity_mismatch');
    const snapshot = structuredClone(e);
    const frozen = Object.freeze({ ...e });
    const a = classifyEvent(frozen);
    const b = classifyEvent(frozen);
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    a.add('tool_changed');
    expect(classifyEvent(frozen)).toEqual(new Set(['call_denied', 'identity_changed']));
    expect(e).toEqual(snapshot);
  });
});
