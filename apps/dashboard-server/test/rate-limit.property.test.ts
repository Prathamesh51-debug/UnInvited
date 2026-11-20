import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { createRateLimiter } from '../src/rate-limit.js';

describe('rate limiter property', () => {
  // Feature: scenarios-dashboard, Property 2: Rate limiter admission bound
  it('Property 2: admissions never exceed capacity + floor(rate * elapsed), and other IPs and groups are unaffected', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 1, max: 600 }),
        fc.array(fc.integer({ min: 0, max: 30_000 }), { maxLength: 80 }),
        (capacity, refillPerMinute, gaps) => {
          let t = 1_000_000;
          const t0 = t;
          const limiter = createRateLimiter({
            now: () => t,
            groups: { g: { capacity, refillPerMinute }, other: { capacity, refillPerMinute } },
          });
          let admitted = 0;
          for (const gap of gaps) {
            t += gap;
            if (limiter.take('g', '10.0.0.1').ok) admitted++;
            expect(admitted).toBeLessThanOrEqual(capacity + Math.floor(((t - t0) * refillPerMinute) / 60_000));
          }
          // Hammering one IP and group leaves a fresh IP and a fresh group with their full capacity.
          for (let i = 0; i < capacity * 3; i++) limiter.take('g', '10.0.0.1');
          for (let i = 0; i < capacity; i++) {
            expect(limiter.take('g', '10.0.0.2').ok).toBe(true);
            expect(limiter.take('other', '10.0.0.1').ok).toBe(true);
          }
        },
      ),
    );
  });
});
