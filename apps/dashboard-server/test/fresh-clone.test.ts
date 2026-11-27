import { describe, expect, it } from 'vitest';
import { SCENARIO_NAMES as SCENARIOS_SOURCE } from '@uninvited/scenarios';
import {
  DEFAULT_SCENARIO,
  SCENARIO_NAMES,
  STEP_NAMES,
  formatReport,
  parseArgs,
  planSteps,
} from '../../../scripts/fresh-clone-lib.mjs';

const CWD = 'repo-root';

describe('fresh-clone parseArgs', () => {
  it('defaults to cwd, all steps, default scenario, no keep', () => {
    const r = parseArgs([], CWD);
    expect(r).toEqual({
      ok: true,
      options: { source: CWD, keep: false, scenario: DEFAULT_SCENARIO, steps: [...STEP_NAMES] },
    });
  });

  it('accepts --keep, --source, --scenario, and --only', () => {
    const r = parseArgs(['--keep', '--source', 'x', '--scenario', 'path-traversal', '--only', 'test,install'], CWD);
    expect(r).toEqual({
      ok: true,
      options: { source: 'x', keep: true, scenario: 'path-traversal', steps: ['install', 'test'] },
    });
  });

  it.each([
    [['--nope']],
    [['--source']],
    [['--source', '--keep']],
    [['--scenario', 'nope']],
    [['--only', 'install,nope']],
    [['--only', '']],
    [['stray']],
  ])('rejects %j', (argv) => {
    const r = parseArgs(argv, CWD);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message.length).toBeGreaterThan(0);
  });

  it('rejects a non-array argv without throwing', () => {
    expect(parseArgs(undefined as unknown as string[], CWD).ok).toBe(false);
  });
});

describe('fresh-clone planSteps', () => {
  it('plans the fixed commands in order', () => {
    const r = parseArgs([], CWD);
    if (!r.ok) throw new Error('parse failed');
    expect(planSteps(r.options).map((s) => s.command)).toEqual([
      'pnpm install --frozen-lockfile',
      'pnpm -r typecheck',
      'pnpm -r build',
      'pnpm test',
      `pnpm scenario ${DEFAULT_SCENARIO}`,
      'pnpm --filter @uninvited/dashboard build:console',
    ]);
  });
});

describe('fresh-clone formatReport', () => {
  it('prints PASS, FAIL, SKIP lines and exits 1 on a failure', () => {
    const r = formatReport([
      { name: 'install', status: 'pass', ms: 12.4 },
      { name: 'typecheck', status: 'fail', ms: 3 },
      { name: 'build', status: 'skipped', ms: 0 },
    ]);
    expect(r.text.split('\n')).toEqual(['PASS  install  12 ms', 'FAIL  typecheck  3 ms', 'SKIP  build  0 ms']);
    expect(r.exitCode).toBe(1);
  });

  it('exits 0 when nothing failed', () => {
    expect(formatReport([{ name: 'install', status: 'pass', ms: 1 }]).exitCode).toBe(0);
  });
});

describe('fresh-clone scenario names', () => {
  it('SCENARIO_NAMES matches the names exported by @uninvited/scenarios', () => {
    expect([...SCENARIO_NAMES].sort()).toEqual([...SCENARIOS_SOURCE].sort());
  });
});
