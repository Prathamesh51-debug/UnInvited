import { describe, expect, it } from 'vitest';
import type { TraceStep } from '@uninvited/scenarios/trace';
import type { SandboxEvent } from '../src/api';
import { describeEvent } from '../src/labels';

function step(over: Partial<TraceStep>): SandboxEvent {
  return {
    id: 1,
    type: 'trace',
    data: { index: 3, agent: 'C', op: 'call', label: 'call crypt__read_file', reasons: [], audit: [], ...over },
  };
}

describe('describeEvent', () => {
  it('labels ALLOW', () => {
    const d = describeEvent(step({ verdict: 'ALLOW', reasons: ['allowed'] }));
    expect(d.label).toBe('Allowed');
    expect(d.tone).toBe('allow');
    expect(d.text).toContain('allowed');
  });

  it.each(['authority_denied', 'resource_invalid'])('labels %s as UnInvited', (reason) => {
    const d = describeEvent(step({ verdict: 'DENY', reasons: [reason] }));
    expect(d.label).toBe('UnInvited (denied)');
    expect(d.tone).toBe('deny');
    expect(d.text).toContain(reason);
  });

  it.each(['tool_changed', 'tool_quarantined', 'identity_mismatch'])('labels %s as Not who you invited', (reason) => {
    const d = describeEvent(step({ verdict: 'DENY', reasons: [reason] }));
    expect(d.label).toBe('Not who you invited (fingerprint changed)');
    expect(d.tone).toBe('changed');
    expect(d.text).toContain(reason);
  });

  it('shows the chain line with block count and labels', () => {
    const d = describeEvent(
      step({ verdict: 'DENY', reasons: ['authority_denied'], chain: { blocks: 3, delegatedTo: ['agent-b', 'agent-c'] } }),
    );
    expect(d.text).toContain('Invitation (Biscuit token): 3 blocks, delegated to agent-b, agent-c');
  });

  it('describes audit and lifecycle events', () => {
    const a = describeEvent({
      id: 2,
      type: 'audit',
      data: { agent: 'B', event: { kind: 'call', tool: 't', verdict: 'DENY', reasons: ['tool_changed'] } },
    });
    expect(a.label).toBe('Not who you invited (fingerprint changed)');
    expect(a.text).toContain('tool_changed');
    expect(describeEvent({ id: 3, type: 'reset', data: null }).text).toBe('Sandbox reset');
    expect(describeEvent({ id: 4, type: 'run_started', data: { scenario: 's', title: 'T' } }).key).toBe('4');
  });
});
