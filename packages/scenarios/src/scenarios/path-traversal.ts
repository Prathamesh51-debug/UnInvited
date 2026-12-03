import type { ScenarioDef } from '../trace.js';
import { CHAIN_STEPS } from './chain.js';

export const pathTraversal: ScenarioDef = {
  name: 'path-traversal',
  title: 'Path traversal',
  steps: [
    ...CHAIN_STEPS,
    {
      op: 'call',
      agent: 'C',
      tool: 'crypt__read_file',
      args: { path: '/builds/checkout/../../private/payments/build.log' },
    },
  ],
};
