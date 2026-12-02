import { describe, expect, it } from 'vitest';
import { expectedMissCases } from '../src/attack/cases/expected-miss.js';
import { ATTACK_CASES, ATTACK_CASE_COUNT } from '../src/attack/registry.js';
import { runAttackSuite } from '../src/attack/runner.js';

describe('attack registry', () => {
  it('has unique ids and a count equal to the list length', () => {
    const ids = ATTACK_CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ATTACK_CASE_COUNT).toBe(ATTACK_CASES.length);
    expect(ATTACK_CASE_COUNT).toBe(49);
  });

  it('has 42 blocked cases, 2 allowed controls, and 5 expected misses', () => {
    const count = (e: string): number => ATTACK_CASES.filter((c) => c.expectation === e).length;
    expect(count('blocked')).toBe(42);
    expect(count('allowed')).toBe(2);
    expect(count('expected-miss')).toBe(5);
  });

  it('documents at least three expected misses', () => {
    expect(ATTACK_CASES.filter((c) => c.expectation === 'expected-miss').length).toBeGreaterThanOrEqual(3);
  });

  it('matches every expected-miss and control case', async () => {
    const report = await runAttackSuite(expectedMissCases);
    expect(report.rows.filter((r) => !r.matched)).toEqual([]);
    expect(report.rows.map((r) => r.actual)).toEqual(['allowed', 'allowed', 'allowed', 'allowed']);
  });
});
