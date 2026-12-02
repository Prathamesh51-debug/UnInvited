import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ATTACK_CASES } from '../src/attack/registry.js';
import { attackExitCode, formatAttackReport, runAttackSuite } from '../src/attack/runner.js';
import type { AttackRow } from '../src/attack/types.js';

const byId = (rows: readonly AttackRow[]): AttackRow[] => [...rows].sort((a, b) => a.id.localeCompare(b.id));

// Feature: judge-ready, Property 6: Attack suite results are deterministic
describe('Property 6: attack suite results are deterministic', () => {
  /**
   * **Validates: Requirements 3.6**
   */
  it('Property 6: two runs of any ordered subset give identical rows, table, and exit code', async () => {
    const subset = fc.uniqueArray(fc.constantFrom(...ATTACK_CASES), { selector: (c) => c.id, minLength: 1, maxLength: 3 });
    await fc.assert(
      fc.asyncProperty(subset, async (cases) => {
        const a = await runAttackSuite(cases);
        const b = await runAttackSuite(cases);
        expect(b.rows).toEqual(a.rows);
        expect(formatAttackReport(b)).toBe(formatAttackReport(a));
        expect(attackExitCode(b)).toBe(attackExitCode(a));
        expect(a.rows.map((r) => r.id)).toEqual(cases.map((c) => c.id));
      }),
    );
  }, 600_000);

  /**
   * **Validates: Requirements 3.6**
   */
  it('Property 6: a case yields the same row in any subset and order as in the full list', async () => {
    const baseline = await runAttackSuite(ATTACK_CASES);
    const baseById = new Map(baseline.rows.map((r) => [r.id, r]));
    const subset = fc.uniqueArray(fc.constantFrom(...ATTACK_CASES), { selector: (c) => c.id, minLength: 1, maxLength: 3 });
    await fc.assert(
      fc.asyncProperty(subset, async (cases) => {
        const report = await runAttackSuite(cases);
        for (const row of byId(report.rows)) expect(row).toEqual(baseById.get(row.id));
        expect(attackExitCode(report)).toBe(report.rows.every((r) => baseById.get(r.id)?.matched) ? 0 : 1);
      }),
    );
  }, 900_000);

  /**
   * **Validates: Requirements 3.6**
   */
  it('Property 6: repeated full runs give identical sorted rows, table, and exit code', async () => {
    const first = await runAttackSuite(ATTACK_CASES);
    const second = await runAttackSuite(ATTACK_CASES);
    expect(byId(second.rows)).toEqual(byId(first.rows));
    expect(formatAttackReport(second)).toBe(formatAttackReport(first));
    expect(attackExitCode(second)).toBe(attackExitCode(first));
  }, 300_000);
});
