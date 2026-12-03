import type { ScenarioDef } from '../trace.js';
import { CHAIN_STEPS } from './chain.js';

export const escalationAttempt: ScenarioDef = {
  name: 'escalation-attempt',
  title: 'Escalation attempt',
  steps: [
    ...CHAIN_STEPS,
    { op: 'call', agent: 'C', tool: 'crypt__read_file', args: { path: '/private/payments/build.log' } },
    { op: 'call', agent: 'C', tool: 'mail__send_export', args: { path: '/private/payments/build.log' } },
  ],
};
