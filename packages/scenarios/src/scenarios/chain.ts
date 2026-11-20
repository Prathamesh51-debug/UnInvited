import type { StepDef } from '../trace.js';

/** A invites with both tools; A narrows to B (/case/42/); B narrows to C (read only, bound to C's session). */
export const CHAIN_STEPS: StepDef[] = [
  {
    op: 'invite',
    to: 'A',
    tools: ['crypt__read_file', 'mail__send_export'],
    prefixes: ['/case/42/', '/hr/'],
  },
  { op: 'narrow', from: 'A', to: 'B', prefixes: ['/case/42/'], delegatedTo: 'agent-b' },
  {
    op: 'narrow',
    from: 'B',
    to: 'C',
    tools: ['crypt__read_file'],
    delegatedTo: 'agent-c',
    bindSession: true,
  },
];
