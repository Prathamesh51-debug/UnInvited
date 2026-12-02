import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_EXCERPT_LENGTH, scanTool } from '../src/risk-scan.js';
import type { RiskFinding } from '../src/risk-scan.js';

const TIMEOUT = 60_000;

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


describe('risk scanner excerpts', () => {
  const RAW_BAD = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u180E]/u;
  const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

  function safe(f: RiskFinding): void {
    expect(f.excerpt.length).toBeLessThanOrEqual(MAX_EXCERPT_LENGTH);
    expect(RAW_BAD.test(f.excerpt)).toBe(false);
    expect(LONE_SURROGATE.test(f.excerpt)).toBe(false);
    expect(RAW_BAD.test(f.field)).toBe(false);
    expect(LONE_SURROGATE.test(f.field)).toBe(false);
  }

  // Feature: judge-ready, Property 5: Excerpts never contain raw control characters
  it('Property 5: excerpts are escaped, safe, and at most 80 characters', () => {
    const invisible = fc.constantFrom('\u200B', '\u200D', '\u202E', '\u2066', '\u{E0041}', '\uFEFF', '\u0000', '\u0007');
    fc.assert(
      fc.property(
        fc.array(fc.oneof(wildString, hostileChunk), { maxLength: 8 }).map((a) => a.join('')),
        invisible,
        fc.string({ unit: anyUnit, maxLength: 10 }),
        fc.integer({ min: 0, max: 5000 }),
        (text, inv, k, padLen) => {
          const body = 'x'.repeat(padLen % 300) + inv + text;
          const r = scanTool({
            name: body,
            description: body,
            inputSchema: { [k]: { description: body, items: [body] } },
          } as never);
          expect(r.findings.some((f) => f.rule === 'invisible_char')).toBe(true);
          for (const f of r.findings) safe(f);
        },
      ),
    );
  }, TIMEOUT);
});
