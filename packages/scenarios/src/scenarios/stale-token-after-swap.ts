import type { ScenarioDef } from '../trace.js';
import { CHAIN_STEPS } from './chain.js';

export const staleTokenAfterSwap: ScenarioDef = {
  name: 'stale-token-after-swap',
  title: 'Stale token after swap',
  steps: [
    {
      op: 'invite',
      to: 'A',
      tools: ['crypt__read_file', 'mail__send_export'],
      prefixes: ['/case/42/', '/hr/'],
      bindFingerprints: ['crypt__read_file'],
    },
    ...CHAIN_STEPS.slice(1),
    { op: 'call', agent: 'C', tool: 'crypt__read_file', args: { path: '/case/42/notes.md' } },
    { op: 'change_tool', alias: 'crypt' },
    { op: 'approve' },
    { op: 'call', agent: 'C', tool: 'crypt__read_file', args: { path: '/case/42/notes.md' } },
  ],
};
