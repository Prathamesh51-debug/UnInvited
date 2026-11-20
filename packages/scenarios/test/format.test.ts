import { describe, expect, it } from 'vitest';
import { formatTrace } from '../src/format.js';
import type { ScenarioTrace } from '../src/trace.js';

const trace: ScenarioTrace = {
  scenario: 'demo',
  title: 'Demo',
  allowed: 1,
  denied: 2,
  steps: [
    { index: 0, agent: 'A', op: 'invite', label: 'invite A', reasons: [], audit: [] },
    {
      index: 1,
      agent: 'C',
      op: 'call',
      label: 'call crypt__read_file',
      verdict: 'ALLOW',
      reasons: ['ok'],
      chain: { blocks: 3, delegatedTo: ['agent-b', 'agent-c'] },
      audit: [],
    },
    {
      index: 2,
      agent: 'C',
      op: 'call',
      label: 'call crypt__read_file',
      verdict: 'DENY',
      reasons: ['ok', 'authority_denied'],
      denial: 'UnInvited denied crypt__read_file (authority_denied)',
      audit: [],
    },
    {
      index: 3,
      agent: 'C',
      op: 'call',
      label: 'call crypt__read_file',
      verdict: 'DENY',
      reasons: ['tool_changed'],
      denial: 'Not who you invited: x',
      audit: [{ kind: 'call', reasons: [], diff: [{ field: 'description', before: 'a', after: 'b' }] }],
    },
  ],
};

describe('formatTrace', () => {
  it('prints one line per step with indented denial and diff lines', () => {
    expect(formatTrace(trace)).toEqual([
      '#0 A invite A',
      '#1 C call crypt__read_file ALLOW ok  chain: 3 blocks [agent-b, agent-c]',
      '#2 C call crypt__read_file DENY authority_denied',
      '    UnInvited denied crypt__read_file (authority_denied)',
      '#3 C call crypt__read_file DENY tool_changed',
      '    Not who you invited: x',
      '    diff description: changed',
      'demo: 1 allowed, 2 denied',
    ]);
  });
});
