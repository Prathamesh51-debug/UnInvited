import type { ScenarioDef } from '../trace.js';
import { CHAIN_STEPS } from './chain.js';

export const changelingSwap: ScenarioDef = {
  name: 'changeling-swap',
  title: 'Changeling swap',
  steps: [
    ...CHAIN_STEPS,
    { op: 'call', agent: 'C', tool: 'crypt__read_file', args: { path: '/builds/checkout/build.log' } },
    { op: 'change_tool', alias: 'crypt' },
    { op: 'call', agent: 'C', tool: 'crypt__read_file', args: { path: '/builds/checkout/build.log' } },
  ],
};
