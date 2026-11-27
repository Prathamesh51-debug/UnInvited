import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  SCENARIO_NAMES,
  STEP_NAMES,
  formatReport,
  parseArgs,
  planSteps,
} from '../../../scripts/fresh-clone-lib.mjs';

const FIXED_COMMANDS = new Set([
  'pnpm install --frozen-lockfile',
  'pnpm -r typecheck',
  'pnpm -r build',
  'pnpm test',
  'pnpm --filter @uninvited/dashboard build:console',
]);

const flagish = fc.constantFrom('--keep', '--source', '--scenario', '--only', '--x', '', 'install,test', 'nope', ...SCENARIO_NAMES);
const argvArb = fc.array(fc.oneof(flagish, fc.string()), { maxLength: 8 });

const optionsArb = fc.record({
  source: fc.string({ minLength: 1 }),
  keep: fc.boolean(),
  scenario: fc.constantFrom(...SCENARIO_NAMES),
  steps: fc.subarray([...STEP_NAMES]),
});

describe('fresh-clone properties', () => {
  // Feature: submission-prep, Property 1: parseArgs total and bounded
  it('Property 1: parseArgs never throws and returns known values or a message', () => {
    // **Validates: Requirements 5.2, 5.3**
    fc.assert(
      fc.property(argvArb, (argv) => {
        const r = parseArgs(argv, 'cwd');
        if (r.ok) {
          expect(SCENARIO_NAMES).toContain(r.options.scenario);
          expect(r.options.steps.every((s) => STEP_NAMES.includes(s))).toBe(true);
        } else {
          expect(r.message.length).toBeGreaterThan(0);
        }
      }),
    );
  });

  // Feature: submission-prep, Property 2: report exit code and no secret text
  it('Property 2: formatReport exit code, one line per result, no secret text', () => {
    // **Validates: Requirements 5.4, 6.4**
    const resultArb = fc.record({
      name: fc.constantFrom(...STEP_NAMES),
      status: fc.constantFrom('pass', 'fail', 'skipped'),
      ms: fc.oneof(fc.double({ noNaN: false }), fc.integer()),
    });
    fc.assert(
      fc.property(fc.array(resultArb, { maxLength: 12 }), (results) => {
        const r = formatReport(results);
        expect(r.exitCode).toBe(results.some((x) => x.status === 'fail') ? 1 : 0);
        expect(r.text === '' ? 0 : r.text.split('\n').length).toBe(results.length);
        expect(r.text).not.toContain('secret=');
      }),
    );
  });

  // Feature: submission-prep, Property 3: fixed command set
  it('Property 3: planSteps emits only fixed commands or pnpm scenario <known>', () => {
    // **Validates: Requirements 5.5**
    fc.assert(
      fc.property(optionsArb, (options) => {
        const plan = planSteps(options);
        expect(plan.length).toBe(options.steps.length);
        for (const step of plan) {
          if (step.name === 'scenario') {
            const m = /^pnpm scenario (.+)$/.exec(step.command);
            expect(m).not.toBeNull();
            expect(SCENARIO_NAMES).toContain(m![1]);
          } else {
            expect(FIXED_COMMANDS.has(step.command)).toBe(true);
          }
        }
      }),
    );
  });
});
