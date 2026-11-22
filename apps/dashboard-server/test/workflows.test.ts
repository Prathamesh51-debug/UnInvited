import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');

// Action versions are deliberately not asserted: they may be pinned as @<sha> # <tag>.
const timeouts = (text: string): number[] =>
  [...text.matchAll(/^\s+timeout-minutes:\s*(\d+)\s*$/gm)].map((m) => Number(m[1]));

describe('workflow files', () => {
  const ci = read('.github/workflows/ci.yml');
  const smoke = read('.github/workflows/smoke.yml');

  it('both workflows request only contents: read at the top level', () => {
    for (const text of [ci, smoke]) {
      expect(text).toMatch(/^permissions:\n  contents: read\n/m);
      expect(text.match(/permissions:/g)).toHaveLength(1);
      expect(text).not.toMatch(/(write|write-all)\s*$/m);
    }
  });

  it('ci.yml secrets job scans the full history with a 15 minute limit', () => {
    const job = ci.slice(ci.indexOf('\n  secrets:'));
    expect(job).toContain('\n  secrets:');
    expect(job).toMatch(/fetch-depth: 0/);
    expect(job).toContain('node scripts/scan-secrets.mjs');
    expect(timeouts(job)).toEqual([15]);
  });

  it('every ci.yml job has a timeout of 15 minutes or less', () => {
    const t = timeouts(ci);
    expect(t).toHaveLength(3);
    for (const n of t) expect(n).toBeLessThanOrEqual(15);
  });

  it('smoke.yml runs every 30 minutes and on manual dispatch', () => {
    expect(smoke).toContain('cron: "*/30 * * * *"');
    expect(smoke).toMatch(/^on:\n {2}schedule:/m);
    expect(smoke).toMatch(/^ {2}workflow_dispatch:/m);
    expect(smoke).toContain('node scripts/smoke.mjs https://uninvited.onrender.com');
  });

  it('smoke.yml has one job with a timeout of 15 minutes or less', () => {
    const t = timeouts(smoke);
    expect(t).toHaveLength(1);
    expect(t[0]).toBeLessThanOrEqual(15);
  });
});
