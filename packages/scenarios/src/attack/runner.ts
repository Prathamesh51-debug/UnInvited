import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AttackActual, AttackCase, AttackCheck, AttackExpectation, AttackReport, AttackRow } from './types.js';

/** `expected-miss` means the attack is known to get through, so it matches an `allowed` result. */
export function expectationMatches(expectation: AttackExpectation, actual: AttackActual): boolean {
  if (actual === 'error') return false;
  return expectation === 'blocked' ? actual === 'blocked' : actual === 'allowed';
}

/** Throws on a duplicate id so a suite cannot be built with two cases sharing a row. */
export function assertUniqueIds(cases: readonly AttackCase[]): void {
  const seen = new Set<string>();
  for (const c of cases) {
    if (seen.has(c.id)) throw new Error(`duplicate attack case id: ${c.id}`);
    seen.add(c.id);
  }
}

/** Runs cases one at a time in the given order, each with its own temp directory. */
export async function runAttackSuite(cases: readonly AttackCase[]): Promise<AttackReport> {
  assertUniqueIds(cases);
  const rows: AttackRow[] = [];
  for (const c of cases) {
    const dir = await mkdtemp(path.join(tmpdir(), 'uninvited-attack-'));
    let actual: AttackActual = 'error';
    let check: AttackCheck = 'none';
    try {
      const keyDir = path.join(dir, 'keys');
      await mkdir(keyDir);
      const outcome = await c.run({ dir, keyDir });
      actual = outcome.actual;
      check = outcome.check;
    } catch {
      actual = 'error';
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
    rows.push({
      id: c.id,
      category: c.category,
      expectation: c.expectation,
      actual,
      check,
      matched: expectationMatches(c.expectation, actual),
    });
  }
  return { rows, allMatched: rows.every((r) => r.matched) };
}

/** Process exit code for a report: 0 when every row matched, 1 otherwise. */
export function attackExitCode(report: AttackReport): 0 | 1 {
  return report.allMatched ? 0 : 1;
}

function cell(text: string): string {
  // Control characters (CR, LF, tab, NUL, DEL, ...) would break the table row, so each becomes a space.
  return text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\|/g, '\\|');
}

/** The markdown table written to docs/attack-results.md. Same rows in, same text out. */
export function formatAttackReport(report: AttackReport): string {
  const lines = [
    '| Case | Category | Expectation | Actual | Check | Result |',
    '|---|---|---|---|---|---|',
    ...report.rows.map(
      (r) =>
        `| ${cell(r.id)} | ${r.category} | ${r.expectation} | ${r.actual} | ${r.check} | ${r.matched ? 'match' : 'MISMATCH'} |`,
    ),
  ];
  return `${lines.join('\n')}\n`;
}
