import { describe, expect, it } from 'vitest';
import { gatewayAttackCases } from '../src/attack/cases/gateway-attacks.js';
import { runAttackSuite } from '../src/attack/runner.js';

describe('gateway attack cases', () => {
  it('has unique ids and a cited source on every case', () => {
    const ids = gatewayAttackCases.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of gatewayAttackCases) {
      expect(c.source.length).toBeGreaterThan(0);
      expect(c.expectation).toBe('blocked');
    }
  });

  it('blocks every attack at the check the case models', async () => {
    const report = await runAttackSuite(gatewayAttackCases);
    expect(report.rows.filter((r) => !r.matched)).toEqual([]);
    expect(report.allMatched).toBe(true);
    const checks = new Map(report.rows.map((r) => [r.id, r.check]));
    expect(checks.get('rug-pull-description-change')).toBe('identity');
    expect(checks.get('rug-pull-schema-change')).toBe('identity');
    expect(checks.get('server-identity-change')).toBe('identity');
    expect(checks.get('wrong-tool-for-invitation')).toBe('authority');
    expect(checks.get('revoked-token')).toBe('authority');
  });
});
