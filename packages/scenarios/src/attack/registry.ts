import { budgetNetworkInputCases } from './cases/budget-network-input.js';
import { expectedMissCases } from './cases/expected-miss.js';
import { gatewayAttackCases } from './cases/gateway-attacks.js';
import { responseGuardCases } from './cases/response-guards.js';
import type { AttackCase } from './types.js';

/** Every attack case in a stable order: gateway, budget/network/input, the expected misses and control, then response guards. */
export const ATTACK_CASES: readonly AttackCase[] = [
  ...gatewayAttackCases,
  ...budgetNetworkInputCases,
  ...expectedMissCases,
  ...responseGuardCases,
];

export const ATTACK_CASE_COUNT: number = ATTACK_CASES.length;
