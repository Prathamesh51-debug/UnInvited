import type { StepDef } from '../trace.js';

/** A invites with both tools; A narrows to B (/builds/checkout/); B narrows to C (read only, bound to C's session). */
export const CHAIN_STEPS: StepDef[] = [
  {
    op: 'invite',
    to: 'A',
    tools: ['crypt__read_file', 'mail__send_export'],
    prefixes: ['/builds/checkout/', '/private/'],
  },
  { op: 'narrow', from: 'A', to: 'B', prefixes: ['/builds/checkout/'], delegatedTo: 'agent-b' },
  {
    op: 'narrow',
    from: 'B',
    to: 'C',
    tools: ['crypt__read_file'],
    delegatedTo: 'agent-c',
    bindSession: true,
  },
];
