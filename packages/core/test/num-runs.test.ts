// Example tests for the FC_NUM_RUNS setup: project-foundation Requirements 6.1, 6.2, 6.3, 6.4.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { resolveNumRuns } from './setup/fast-check.js';

describe('resolveNumRuns', () => {
  it('gives 100 when FC_NUM_RUNS is unset', () => {
    expect(resolveNumRuns(undefined)).toBe(100);
  });

  it('gives 100 when FC_NUM_RUNS is empty', () => {
    expect(resolveNumRuns('')).toBe(100);
  });

  it('gives n for a canonical positive integer', () => {
    expect(resolveNumRuns('250')).toBe(250);
  });

  // Number() accepts most of these spellings, so each one checks the canonical-form rule.
  it.each([
    ['0', 'zero'],
    ['-5', 'minus sign'],
    ['+5', 'plus sign'],
    ['05', 'leading zero'],
    ['1.5', 'decimal part'],
    ['1e3', 'exponent'],
    ['0x10', 'hex'],
    [' 50', 'leading space'],
    ['50 ', 'trailing space'],
    ['abc', 'not a number'],
    ['9007199254740993', 'above Number.MAX_SAFE_INTEGER'],
  ])('throws for %j (%s), naming FC_NUM_RUNS and quoting the value', (raw) => {
    expect(() => resolveNumRuns(raw)).toThrow('FC_NUM_RUNS');
    expect(() => resolveNumRuns(raw)).toThrow(`"${raw}"`);
  });
});

describe('fast-check global configuration', () => {
  it('uses the run count that resolveNumRuns gives for FC_NUM_RUNS', () => {
    expect(fc.readConfigureGlobal().numRuns).toBe(resolveNumRuns(process.env.FC_NUM_RUNS));
  });
});
