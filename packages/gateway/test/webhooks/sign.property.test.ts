import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { signPayload, verifySignature } from '../../src/webhooks/sign.js';

const TIMEOUT = 60_000;

const secretArb = fc.uint8Array({ minLength: 1, maxLength: 64 });
const bodyArb = fc.uint8Array({ minLength: 0, maxLength: 256 });
const tsArb = fc.integer({ min: 1_000, max: 4_000_000_000 });
const windowArb = fc.integer({ min: 0, max: 3_600 });

/** A signed delivery plus a clock inside (or exactly on the edge of) the window. */
const deliveryArb = fc
  .record({ secret: secretArb, body: bodyArb, ts: tsArb, window: windowArb })
  .chain((d) =>
    fc.integer({ min: -d.window, max: d.window }).map((offset) => {
      const timestamp = String(d.ts);
      return { ...d, timestamp, now: d.ts + offset, header: signPayload(d.secret, d.body, timestamp) };
    }),
  );

function flipByte(bytes: Uint8Array, index: number, xor: number): Uint8Array {
  const copy = Uint8Array.from(bytes);
  copy[index % copy.length] = (copy[index % copy.length] as number) ^ xor;
  return copy;
}

describe('webhook signature verification', () => {
  // Feature: change-watch, Property 1: Signature verification accepts only the exact signed payload within the window
  it('Property 1: accepts exactly the signed (secret, body, timestamp) within the window', () => {
    fc.assert(
      fc.property(deliveryArb, (d) => {
        expect(verifySignature(d.secret, d.body, d.timestamp, d.header, d.now, d.window)).toBe(true);
      }),
    );
  }, TIMEOUT);

  it('Property 1: rejects any single modified body byte, or a body byte added or removed', () => {
    fc.assert(
      fc.property(
        deliveryArb,
        fc.nat(),
        fc.integer({ min: 1, max: 255 }),
        (d, index, xor) => {
          if (d.body.length > 0) {
            const changed = flipByte(d.body, index, xor);
            expect(verifySignature(d.secret, changed, d.timestamp, d.header, d.now, d.window)).toBe(false);
            const shorter = d.body.subarray(0, d.body.length - 1);
            expect(verifySignature(d.secret, shorter, d.timestamp, d.header, d.now, d.window)).toBe(false);
          }
          const longer = Uint8Array.from([...d.body, xor]);
          expect(verifySignature(d.secret, longer, d.timestamp, d.header, d.now, d.window)).toBe(false);
        },
      ),
    );
  }, TIMEOUT);

  it('Property 1: rejects any modified secret byte', () => {
    fc.assert(
      fc.property(deliveryArb, fc.nat(), fc.integer({ min: 1, max: 255 }), (d, index, xor) => {
        const other = flipByte(d.secret, index, xor);
        expect(verifySignature(other, d.body, d.timestamp, d.header, d.now, d.window)).toBe(false);
      }),
    );
  }, TIMEOUT);

  it('Property 1: rejects any modified timestamp, even one still inside the window', () => {
    fc.assert(
      fc.property(deliveryArb, fc.integer({ min: -3_600, max: 3_600 }).filter((n) => n !== 0), (d, shift) => {
        const other = String(Math.max(0, Number(d.timestamp) + shift));
        fc.pre(other !== d.timestamp);
        // Keep the clock near the altered timestamp so only the signature can reject it.
        expect(verifySignature(d.secret, d.body, other, d.header, Number(other), d.window)).toBe(false);
      }),
    );
  }, TIMEOUT);

  it('Property 1: rejects a timestamp string edited at any single character', () => {
    fc.assert(
      fc.property(deliveryArb, fc.nat(), fc.constantFrom('0', '1', '9', ' ', '+', '-', '.', 'e', 'x'), (d, index, ch) => {
        const i = index % d.timestamp.length;
        const edited = d.timestamp.slice(0, i) + ch + d.timestamp.slice(i + 1);
        fc.pre(edited !== d.timestamp);
        expect(verifySignature(d.secret, d.body, edited, d.header, d.now, d.window)).toBe(false);
      }),
    );
  }, TIMEOUT);

  it('Property 1: rejects any single-character change to the header text', () => {
    fc.assert(
      fc.property(deliveryArb, fc.nat(), fc.string({ minLength: 1, maxLength: 1 }), (d, index, ch) => {
        const i = index % d.header.length;
        const edited = d.header.slice(0, i) + ch + d.header.slice(i + 1);
        fc.pre(edited !== d.header);
        expect(verifySignature(d.secret, d.body, d.timestamp, edited, d.now, d.window)).toBe(false);
      }),
    );
  }, TIMEOUT);

  it('Property 1: rejects any other version prefix, truncation, or appended text', () => {
    fc.assert(
      fc.property(
        deliveryArb,
        fc.constantFrom('v0', 'v2', 'V1', 'sha256', '', 'v1v1'),
        fc.string({ minLength: 1, maxLength: 8 }),
        (d, version, extra) => {
          const digest = d.header.slice('v1='.length);
          for (const header of [
            `${version}=${digest}`,
            digest,
            d.header.slice(0, -1),
            `${d.header}${extra}`,
            `${d.header}, ${d.header}`,
          ]) {
            expect(verifySignature(d.secret, d.body, d.timestamp, header, d.now, d.window)).toBe(false);
          }
        },
      ),
    );
  }, TIMEOUT);

  it('Property 1: rejects a clock outside the window, before or after, with a correct signature', () => {
    fc.assert(
      fc.property(
        deliveryArb,
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.boolean(),
        (d, beyond, future) => {
          const now = future ? d.ts + d.window + beyond : d.ts - d.window - beyond;
          expect(verifySignature(d.secret, d.body, d.timestamp, d.header, now, d.window)).toBe(false);
        },
      ),
    );
  }, TIMEOUT);

  it('Property 1: never throws on arbitrary header, timestamp, and clock values', () => {
    fc.assert(
      fc.property(
        secretArb,
        bodyArb,
        fc.oneof(fc.string(), fc.string({ unit: 'binary' }), fc.constantFrom('v1=', 'v1=' + 'g'.repeat(64), '\u0000')),
        fc.oneof(fc.string(), fc.string({ unit: 'binary' }), tsArb.map(String)),
        fc.oneof(fc.double({ noNaN: false }), fc.integer()),
        fc.oneof(fc.double({ noNaN: false }), fc.nat()),
        (secret, body, header, timestamp, now, window) => {
          expect(() => verifySignature(secret, body, timestamp, header, now, window)).not.toThrow();
          expect(typeof verifySignature(secret, body, timestamp, header, now, window)).toBe('boolean');
        },
      ),
    );
  }, TIMEOUT);
});
