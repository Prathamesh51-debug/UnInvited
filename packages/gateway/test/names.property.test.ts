import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ALIAS_PATTERN, prefixName, splitName } from '../src/names.js';

const aliasArb = fc.stringMatching(ALIAS_PATTERN);
const toolArb = fc.oneof(
  fc.string({ maxLength: 60 }),
  fc.array(fc.constantFrom('a', '_', '__', 'b'), { maxLength: 20 }).map((p) => p.join('')),
);

describe('names', () => {
  // Feature: gateway-pinning, Property 4: Prefixed names split back
  // **Validates: Requirements 1.1, 1.2, 1.3, 1.4, 1.5, 2.5**
  it('Property 4: prefixed names split back', () => {
    fc.assert(
      fc.property(aliasArb, toolArb, (alias, tool) => {
        const name = prefixName(alias, tool);
        fc.pre(name !== undefined);
        expect(splitName(name as string)).toEqual({ alias, tool });
      }),
    );
  });
  it('rejects over-long names and non-alias prefixes', () => {
    expect(prefixName('a', 'x'.repeat(126))).toBeUndefined();
    expect(prefixName('a', 'x'.repeat(125))).toHaveLength(128);
    expect(splitName('noseparator')).toBeUndefined();
    expect(splitName('Bad__tool')).toBeUndefined();
    expect(splitName('__tool')).toBeUndefined();
  });
});