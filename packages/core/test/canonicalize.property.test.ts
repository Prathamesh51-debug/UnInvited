import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { canonicalize } from '../src/index.js';
import type { Json } from '../src/index.js';

import { reorder } from './reorder.js';

const jsonArb = fc.jsonValue({ maxDepth: 3 }) as fc.Arbitrary<Json>;

describe('canonicalize properties', () => {
  // Feature: tool-identity, Property 1: Canonical form is key-order independent and stable
  it('Property 1: canonical form is key-order independent and idempotent', () => {
    fc.assert(
      fc.property(jsonArb, fc.integer(), (v, seed) => {
        const c = canonicalize(v);
        expect(canonicalize(reorder(v, seed))).toBe(c);
        expect(canonicalize(JSON.parse(c) as Json)).toBe(c);
      }),
    );
  });
});
