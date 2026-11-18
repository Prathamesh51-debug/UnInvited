import { posix } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { normalizeResource } from '../src/normalize.js';

const safeSegment = fc.stringMatching(/^[A-Za-z0-9_-]{1,12}(\.[A-Za-z0-9]{1,4})?$/);

const hostileSegment = fc.constantFrom(
  '..', '.', '', '%2F', '%2f', '%5C', '%5c', '%252F', '%252f', '%2e%2e', '%2E', '\\',
  '\u0000', '\u001f', '\u007f', '.. ', ' ..', '. ', '...', ' ', 'a b', 'é', '%41',
);

const segment = fc.oneof({ weight: 3, arbitrary: safeSegment }, { weight: 2, arbitrary: hostileSegment });

const prefixArb = fc
  .array(safeSegment, { minLength: 0, maxLength: 3 })
  .map((segs) => '/' + segs.map((s) => s + '/').join(''));

const twice = (s: string): string[] => {
  const out = [s];
  try {
    const once = decodeURIComponent(s);
    out.push(once);
    out.push(decodeURIComponent(once));
  } catch {
    // malformed escapes: nothing more to decode
  }
  return out;
};

describe('normalize properties', () => {
  // Feature: authority, Property 2: NORM An accepted path stays inside its prefix
  it('NORM: an accepted path stays inside its prefix', () => {
    fc.assert(
      fc.property(
        prefixArb,
        fc.array(segment, { maxLength: 6 }),
        fc.boolean(),
        fc.boolean(),
        (prefix, segs, nearMiss, reuse) => {
          const base = nearMiss && prefix !== '/' ? prefix.slice(0, -1) + '0/' : prefix;
          const head = reuse ? base : '/';
          const p = (head === '/' ? '/' : head) + segs.join('/');
          const r = normalizeResource(p);
          if (!r.ok || !p.startsWith(prefix)) return;
          expect(r.path).toBe(p);
          expect(posix.normalize(p).startsWith(prefix)).toBe(true);
          for (const s of p.split('/').slice(1)) {
            expect(s === '.' || s === '..').toBe(false);
          }
          for (const d of twice(p)) {
            expect(posix.normalize(d).startsWith(prefix)).toBe(true);
          }
        },
      ),
    );
  });
});
