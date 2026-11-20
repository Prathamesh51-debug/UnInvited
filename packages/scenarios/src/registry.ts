import type { ScenarioDef } from './trace.js';
import { changelingSwap } from './scenarios/changeling-swap.js';
import { escalationAttempt } from './scenarios/escalation-attempt.js';
import { legitDelegation } from './scenarios/legit-delegation.js';
import { pathTraversal } from './scenarios/path-traversal.js';
import { staleTokenAfterSwap } from './scenarios/stale-token-after-swap.js';

export const SCENARIO_NAMES = [
  'legit-delegation',
  'escalation-attempt',
  'changeling-swap',
  'stale-token-after-swap',
  'path-traversal',
] as const;

const DEFS: Record<string, ScenarioDef> = Object.assign(Object.create(null) as Record<string, ScenarioDef>, {
  'legit-delegation': legitDelegation,
  'escalation-attempt': escalationAttempt,
  'changeling-swap': changelingSwap,
  'stale-token-after-swap': staleTokenAfterSwap,
  'path-traversal': pathTraversal,
});

export const SCENARIOS: { name: string; title: string }[] = SCENARIO_NAMES.map((name) => ({
  name,
  title: DEFS[name]!.title,
}));

export function lookupScenario(name: string): ScenarioDef | undefined {
  return Object.hasOwn(DEFS, name) ? DEFS[name] : undefined;
}
