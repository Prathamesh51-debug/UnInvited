import { describe, expect, it } from 'vitest';
import { runAttackSuite } from '../src/attack/runner.js';
import { budgetNetworkInputCases } from '../src/attack/cases/budget-network-input.js';

describe('budget, workspace, SSRF, webhook, injection, and malformed-input attack cases', () => {
  it('has unique ids, a source for each case, and every case blocked as expected', async () => {
    expect(new Set(budgetNetworkInputCases.map((c) => c.id)).size).toBe(budgetNetworkInputCases.length);
    for (const c of budgetNetworkInputCases) {
      expect(c.source.length).toBeGreaterThan(0);
      expect(c.expectation).toBe('blocked');
    }
    const report = await runAttackSuite(budgetNetworkInputCases);
    const bad = report.rows.filter((r) => !r.matched);
    expect(bad).toEqual([]);
    expect(report.allMatched).toBe(true);
  });
});
