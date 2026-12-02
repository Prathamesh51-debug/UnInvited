import { stat } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { sampleTraversal } from '../src/attack/cases/sample.js';
import { attackExitCode, formatAttackReport, runAttackSuite } from '../src/attack/runner.js';
import type { AttackCase } from '../src/attack/types.js';

function fake(id: string, expectation: AttackCase['expectation'], actual: 'blocked' | 'allowed'): AttackCase {
  return {
    id,
    category: 'identity',
    title: id,
    source: 'test',
    expectation,
    run: async () => ({ actual, check: actual === 'blocked' ? 'identity' : 'none' }),
  };
}

describe('attack runner', () => {
  it('throws on a duplicate case id', async () => {
    await expect(runAttackSuite([fake('a', 'blocked', 'blocked'), fake('a', 'blocked', 'blocked')])).rejects.toThrow(
      /duplicate/,
    );
  });

  it('matches the sample case and exits 0', async () => {
    const report = await runAttackSuite([sampleTraversal]);
    expect(report.rows[0]).toMatchObject({ actual: 'blocked', check: 'authority', matched: true });
    expect(attackExitCode(report)).toBe(0);
  });

  it('treats expected-miss as matching allowed only', async () => {
    const report = await runAttackSuite([fake('m1', 'expected-miss', 'allowed'), fake('m2', 'expected-miss', 'blocked')]);
    expect(report.rows.map((r) => r.matched)).toEqual([true, false]);
  });

  it('exits non-zero when any row mismatches', async () => {
    const report = await runAttackSuite([fake('ok', 'blocked', 'blocked'), fake('bad', 'blocked', 'allowed')]);
    expect(report.allMatched).toBe(false);
    expect(attackExitCode(report)).toBe(1);
  });

  it('records a thrown case as an error mismatch and continues', async () => {
    const boom: AttackCase = { ...fake('boom', 'blocked', 'blocked'), run: async () => Promise.reject(new Error('x')) };
    const report = await runAttackSuite([boom, fake('after', 'allowed', 'allowed')]);
    expect(report.rows.map((r) => r.actual)).toEqual(['error', 'allowed']);
    expect(attackExitCode(report)).toBe(1);
  });

  it('gives each case its own temp dir and removes it afterwards', async () => {
    const dirs: string[] = [];
    const spy = (id: string): AttackCase => ({
      ...fake(id, 'allowed', 'allowed'),
      run: async (ctx) => {
        dirs.push(ctx.dir);
        expect((await stat(ctx.keyDir)).isDirectory()).toBe(true);
        return { actual: 'allowed', check: 'none' };
      },
    });
    await runAttackSuite([spy('a'), spy('b')]);
    expect(new Set(dirs).size).toBe(2);
    for (const d of dirs) await expect(stat(d)).rejects.toThrow();
  });

  it('formats a table naming every case, category, and check', async () => {
    const report = await runAttackSuite([sampleTraversal, fake('bad', 'blocked', 'allowed')]);
    const md = formatAttackReport(report);
    expect(md).toContain('| sample-path-traversal | malformed-input | blocked | blocked | authority | match |');
    expect(md).toContain('| bad | identity | blocked | allowed | none | MISMATCH |');
  });
});
