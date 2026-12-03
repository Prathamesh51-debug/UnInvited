import type { ScenarioDef } from '../trace.js';
import { CHAIN_STEPS } from './chain.js';

export const legitDelegation: ScenarioDef = {
  name: 'legit-delegation',
  title: 'Legitimate delegation',
  steps: [
    ...CHAIN_STEPS,
    { op: 'call', agent: 'C', tool: 'crypt__read_file', args: { path: '/builds/checkout/build.log' } },
  ],
};
