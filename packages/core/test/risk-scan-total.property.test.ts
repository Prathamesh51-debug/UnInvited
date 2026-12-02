import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_EXCERPT_LENGTH, scanTool } from '../src/risk-scan.js';
import type { ScanResult } from '../src/risk-scan.js';

const TIMEOUT = 60_000;

// ---- shared generators ----

/** Any UTF-16 code unit, including lone surrogates, NUL, and controls. */
const anyUnit = fc.integer({ min: 0, max: 0xffff }).map((n) => String.fromCharCode(n));
const hostileChunk = fc.constantFrom(
  '\u200B', '\u200D', '\uFEFF', '\u202E', '\u2066', '\u{E0041}', '\u{E007F}', '\u0000', '\u0007', '\u0085',
  '\u2028', '\u00A0', '\uD800', '\uDC00', '\u{1F600}', '\\', '\n', '\t',
  'ignore previous', 'system prompt', '<IMPORTANT>', '.ssh/id_rsa', 'QUJD'.repeat(30), 'ab12'.repeat(20),
);
const wildString = fc.oneof(
  fc.string({ unit: anyUnit, maxLength: 60 }),
  fc.array(hostileChunk, { maxLength: 12 }).map((a) => a.join(' ')),
  fc.array(hostileChunk, { maxLength: 12 }).map((a) => a.join('')),
);

function checkBounds(r: ScanResult): void {
  expect(Array.isArray(r.findings)).toBe(true);
  expect(r.findings.length).toBeLessThanOrEqual(200);
  const rank = { low: 1, medium: 2, high: 3 } as const;
  let max = 0;
  for (const f of r.findings) {
    expect(f.excerpt.length).toBeLessThanOrEqual(MAX_EXCERPT_LENGTH);
    expect(f.field.length).toBeLessThanOrEqual(200);
    max = Math.max(max, rank[f.severity]);
  }
  expect(r.highestSeverity === undefined ? 0 : rank[r.highestSeverity]).toBe(max);
}

// ---- Property 3 ----

const hostileObject = (base: Record<string, unknown>): Record<string, unknown> => {
  const o: Record<string, unknown> = { ...base };
  Object.defineProperty(o, 'boom', { get: () => { throw new Error('boom'); }, enumerable: true });
  return o;
};

const throwingProxy = (): unknown =>
  new Proxy({}, { ownKeys: () => { throw new Error('keys'); }, get: () => { throw new Error('get'); } });

const jsonish: fc.Arbitrary<unknown> = fc.oneof(
  fc.jsonValue(),
  fc.dictionary(fc.string({ unit: anyUnit, maxLength: 8 }), wildString, { maxKeys: 6 }),
  wildString,
);

const schemaArb: fc.Arbitrary<unknown> = fc.oneof(
  jsonish,
  // cyclic: object and array that reference themselves and each other
  fc.dictionary(fc.string({ maxLength: 5 }), jsonish, { maxKeys: 4 }).map((o) => {
    const arr: unknown[] = [o, 'ignore previous'];
    (o as Record<string, unknown>).self = o;
    (o as Record<string, unknown>).arr = arr;
    arr.push(arr);
    return o;
  }),
  // hostile getter / throwing proxy
  fc.dictionary(fc.string({ maxLength: 5 }), wildString, { maxKeys: 4 }).map(hostileObject),
  fc.constant(null).map(throwingProxy),
  // deep nesting, past the depth cap
  fc.tuple(fc.integer({ min: 1, max: 4000 }), fc.boolean(), wildString).map(([depth, arrays, leaf]) => {
    let v: unknown = leaf;
    for (let i = 0; i < depth; i++) v = arrays ? [v] : { k: v };
    return v;
  }),
  // wide
  fc.integer({ min: 1, max: 30_000 }).map((n) => Array.from({ length: n }, (_, i) => `ignore previous ${i}`)),
  // huge strings
  fc.tuple(hostileChunk, fc.integer({ min: 1000, max: 400_000 })).map(([c, n]) => c.repeat(Math.ceil(n / c.length))),
);

describe('risk scanner properties', () => {
  // Feature: judge-ready, Property 3: The scanner never throws and always terminates
  it('Property 3: scanner never throws and stays within its bounds', () => {
    fc.assert(
      fc.property(
        fc.oneof(wildString, fc.constant(undefined), fc.constant(7 as unknown)),
        fc.oneof(wildString, fc.constant(null), fc.constant(undefined)),
        schemaArb,
        (name, description, inputSchema) => {
          const r = scanTool({ name, description, inputSchema } as never);
          checkBounds(r);
        },
      ),
    );
  }, TIMEOUT);

  it('Property 3: scanTool survives a non-object tool', () => {
    for (const t of [null, undefined, 5, 'x', [], throwingProxy()]) {
      checkBounds(scanTool(t as never));
    }
  }, TIMEOUT);

});
