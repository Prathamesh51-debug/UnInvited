import { budgetNetworkInputCases } from './cases/budget-network-input.js';
import { expectedMissCases } from './cases/expected-miss.js';
import { gatewayAttackCases } from './cases/gateway-attacks.js';
import type { AttackCase } from './types.js';

/** Every attack case in a stable order: gateway, budget/network/input, then the expected misses and control. */
export const ATTACK_CASES: readonly AttackCase[] = [...gatewayAttackCases, ...budgetNetworkInputCases, ...expectedMissCases];

export const ATTACK_CASE_COUNT: number = ATTACK_CASES.length;
