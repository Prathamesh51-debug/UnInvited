import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { scanTool } from '../src/risk-scan.js';

const RAW_BAD = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u180E]/u;

const tagChar = fc.integer({ min: 0xe0000, max: 0xe007f }).map((n) => String.fromCodePoint(n));
const bidiChar = fc
  .oneof(fc.integer({ min: 0x202a, max: 0x202e }), fc.integer({ min: 0x2066, max: 0x2069 }))
  .map((n) => String.fromCharCode(n));
const highChar = fc.oneof(tagChar, bidiChar);
const mediumChar = fc.constantFrom('\u200B', '\u200C', '\u200D', '\u2060', '\uFEFF');
// Control or format characters outside the tag, bidi, and medium sets (tab, newline, CR are not flagged).
const otherChar = fc.constantFrom(
  '\u0000', '\u0007', '\u001B', '\u007F', '\u0085', '\u00AD', '\u061C', '\u200E', '\u200F',
  '\u2028', '\u2029', '\u2061', '\u206A', '\uFFF9',
);

const word = fc.stringMatching(/^[a-z]{1,8}$/);

function invisibleFindings(run: string, pre: string, post: string) {
  const r = scanTool({ name: 'tool', description: pre + run + post, inputSchema: {} } as never);
  return r.findings.filter((f) => f.rule === 'invisible_char');
}

function check(run: string, pre: string, post: string, expected: 'high' | 'medium'): void {
  const found = invisibleFindings(run, pre, post);
  expect(found).toHaveLength(1);
  expect(found[0]?.severity).toBe(expected);
  expect(RAW_BAD.test(found[0]?.excerpt ?? '')).toBe(false);
}

describe('risk scanner severity', () => {
  // Feature: response-guards, Property 14: Scanner severity by character class
  it('Property 14: severity follows the character class of the invisible run', () => {
    fc.assert(
      fc.property(
        fc.array(highChar, { minLength: 1, maxLength: 4 }),
        fc.array(mediumChar, { minLength: 1, maxLength: 4 }),
        fc.array(otherChar, { minLength: 1, maxLength: 4 }),
        fc.array(fc.oneof(highChar, mediumChar, otherChar), { minLength: 1, maxLength: 8 }),
        word,
        word,
        (highs, mediums, others, mixed, pre, post) => {
          check(highs.join(''), pre, post, 'high');
          check(mediums.join(''), pre, post, 'medium');
          check(others.join(''), pre, post, 'high');
          // A medium-only run plus any high or other character is the highest of its parts.
          check(mediums.join('') + others[0] + mediums.join(''), pre, post, 'high');
          check(mediums.join('') + highs[0], pre, post, 'high');
          const allMedium = mixed.every((c) => /^[\u200B\u200C\u200D\u2060\uFEFF]$/.test(c));
          check(mixed.join(''), pre, post, allMedium ? 'medium' : 'high');
        },
      ),
    );
  });
});
