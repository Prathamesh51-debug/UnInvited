import { describe, it, expect } from 'vitest';
import type { TraceStep } from '@uninvited/scenarios/trace';
import { buildGraph, STATE_LABEL } from '../src/model/graph';
import { ROOM_LABEL, roomOf } from '../src/model/rooms';
import { FIXTURES } from './events';

const CHAIN_AGENTS = [
  { id: 'A', parent: 'host' },
  { id: 'B', parent: 'A', delegatedTo: 'agent-b' },
  { id: 'C', parent: 'B', delegatedTo: 'agent-c' },
];

function edgeSummary(steps: readonly TraceStep[]) {
  return buildGraph(steps).edges.map((e) => [e.step, e.target, e.state]);
}

describe('buildGraph on the five fixtures', () => {
  it('legit-delegation: A, B, C, and one lit call to the study', () => {
    const g = buildGraph(FIXTURES['legit-delegation'].steps);
    expect(g.agents).toEqual(CHAIN_AGENTS);
    expect(edgeSummary(FIXTURES['legit-delegation'].steps)).toEqual([[3, 'study', 'lit']]);
    expect(g.rooms).toEqual({ study: 'lit', cases: 'idle', cellar: 'idle', mailer: 'idle' });
    expect(g.doors).toEqual({ crypt: false, mail: false });
  });

  it('escalation-attempt: two blocked edges, at the cellar and at the mailer door', () => {
    const g = buildGraph(FIXTURES['escalation-attempt'].steps);
    expect(g.agents).toEqual(CHAIN_AGENTS);
    expect(g.edges).toEqual([
      { step: 3, agent: 'C', target: 'cellar', tool: 'crypt__read_file', path: '/private/payments/build.log', state: 'blocked', reasons: ['ok', 'authority_denied'] },
      { step: 4, agent: 'C', target: 'mailer', tool: 'mail__send_export', path: '/private/payments/build.log', state: 'blocked', reasons: ['ok', 'authority_denied'] },
    ]);
    expect(g.rooms).toEqual({ study: 'idle', cases: 'idle', cellar: 'blocked', mailer: 'blocked' });
    expect(g.doors).toEqual({ crypt: false, mail: false });
  });

  it('escalation with an earlier allowed study call: the study is lit', () => {
    const steps = [...FIXTURES['legit-delegation'].steps, ...FIXTURES['escalation-attempt'].steps.slice(3)];
    const g = buildGraph(steps);
    expect(g.edges.map((e) => e.state)).toEqual(['lit', 'blocked', 'blocked']);
    expect(g.rooms).toEqual({ study: 'lit', cases: 'idle', cellar: 'blocked', mailer: 'blocked' });
  });

  it('changeling-swap: the second call is changed and the crypt door is marked', () => {
    const g = buildGraph(FIXTURES['changeling-swap'].steps);
    expect(g.agents).toEqual(CHAIN_AGENTS);
    expect(edgeSummary(FIXTURES['changeling-swap'].steps)).toEqual([
      [3, 'study', 'lit'],
      [5, 'study', 'changed'],
    ]);
    expect(g.rooms.study).toBe('lit');
    expect(g.doors).toEqual({ crypt: true, mail: false });
  });

  it('stale-token-after-swap: authority_denied after change_tool is changed and marks the crypt door', () => {
    const g = buildGraph(FIXTURES['stale-token-after-swap'].steps);
    expect(g.agents).toEqual(CHAIN_AGENTS);
    expect(edgeSummary(FIXTURES['stale-token-after-swap'].steps)).toEqual([
      [3, 'study', 'lit'],
      [6, 'study', 'changed'],
    ]);
    expect(g.doors).toEqual({ crypt: true, mail: false });
  });

  it('path-traversal: blocked at the study threshold with resource_invalid', () => {
    const g = buildGraph(FIXTURES['path-traversal'].steps);
    expect(g.edges).toHaveLength(1);
    expect(g.edges[0]).toMatchObject({ target: 'study', state: 'blocked', reasons: ['ok', 'resource_invalid'] });
    expect(g.rooms).toEqual({ study: 'blocked', cases: 'idle', cellar: 'idle', mailer: 'idle' });
    expect(g.doors).toEqual({ crypt: false, mail: false });
  });

  it('an authority_denied crypt DENY without a prior change_tool stays blocked', () => {
    const steps = FIXTURES['stale-token-after-swap'].steps.filter((s) => s.op !== 'change_tool');
    const g = buildGraph(steps);
    expect(g.edges.map((e) => e.state)).toEqual(['lit', 'blocked']);
    expect(g.doors.crypt).toBe(false);
  });

  it('an identity reason on a mail__ call marks the mail door', () => {
    const step: TraceStep = {
      index: 0,
      agent: 'A',
      op: 'call',
      label: 'call mail__send_export /hr/x',
      verdict: 'DENY',
      reasons: ['tool_changed'],
      audit: [],
      call: { tool: 'mail__send_export', path: '/hr/x' },
    };
    const g = buildGraph([step]);
    expect(g.edges[0]).toMatchObject({ target: 'mailer', state: 'changed' });
    expect(g.doors).toEqual({ crypt: false, mail: true });
  });

  it('a swap_token step records who the invitation came from', () => {
    const swap: TraceStep = { index: 3, agent: 'C', op: 'swap_token', label: 'swap', reasons: [], audit: [], from: 'A' };
    const g = buildGraph([...FIXTURES['legit-delegation'].steps.slice(0, 3), swap]);
    expect(g.agents.find((a) => a.id === 'C')).toMatchObject({ parent: 'B', swappedFrom: 'A' });
  });

  it('does not mutate the fixture steps', () => {
    const before = JSON.stringify(FIXTURES['changeling-swap'].steps);
    buildGraph(FIXTURES['changeling-swap'].steps);
    expect(JSON.stringify(FIXTURES['changeling-swap'].steps)).toBe(before);
  });
});

describe('labels', () => {
  it('STATE_LABEL uses the event-log wording', () => {
    expect(STATE_LABEL).toEqual({ lit: 'Allowed', blocked: 'UnInvited (denied)', changed: 'Not who you invited' });
  });

  it('ROOM_LABEL names the three rooms', () => {
    expect(ROOM_LABEL).toEqual({ study: 'the study', cases: 'other cases', cellar: 'the cellar' });
    expect(roomOf('/case/42/notes.md')).toBe('study');
    expect(roomOf('/case/7/x')).toBe('cases');
    expect(roomOf('/case/420/x')).toBe('cases');
    expect(roomOf('/hr/salaries.csv')).toBe('cellar');
    expect(roomOf('/hrx/a')).toBe('cases');
  });
});
