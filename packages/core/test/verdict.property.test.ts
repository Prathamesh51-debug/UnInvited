import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { combineVerdicts, type Verdict } from '../src/index.js';

// Lists of 0 to 20 verdicts. fc.array has minLength 0, so the empty list is generated too.
const verdictLists = fc.array(fc.constantFrom<Verdict>('ALLOW', 'DENY'), { maxLength: 20 });

describe('combineVerdicts', () => {
  // Feature: project-foundation, Property 1: Deny-overrides with default deny
  it('Property 1: Deny-overrides with default deny (ALLOW only for a non-empty list with no DENY)', () => {
    fc.assert(
      fc.property(verdictLists, (verdicts) => {
        // Reference model, written without the implementation's `every` call.
        const expected: Verdict = verdicts.length > 0 && !verdicts.includes('DENY') ? 'ALLOW' : 'DENY';
        expect(combineVerdicts(verdicts)).toBe(expected);
      }),
    );
  });
});
