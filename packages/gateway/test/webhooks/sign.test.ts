import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signPayload, verifySignature } from '../../src/webhooks/sign.js';

const secret = 'whsec-test-secret-value';
const body = new TextEncoder().encode('{"kind":"call_denied"}');
const ts = '1700000000';
const now = 1_700_000_000;

describe('signPayload', () => {
  it('matches an independent HMAC-SHA256 of "<timestamp>.<body>" with a v1= prefix', () => {
    const expected = createHmac('sha256', secret).update(`${ts}.{"kind":"call_denied"}`).digest('hex');
    expect(signPayload(secret, body, ts)).toBe(`v1=${expected}`);
  });

  it('accepts byte secrets the same as the equivalent string', () => {
    expect(signPayload(new TextEncoder().encode(secret), body, ts)).toBe(signPayload(secret, body, ts));
  });
});

describe('verifySignature', () => {
  const good = signPayload(secret, body, ts);
  const verify = (header: string, nowSeconds = now, window = 300, b = body, t = ts, s = secret) =>
    verifySignature(s, b, t, header, nowSeconds, window);

  it('accepts the matching lowercase signature and rejects uppercase hex', () => {
    expect(verify(good)).toBe(true);
    expect(verify(`v1=${good.slice(3).toUpperCase()}`)).toBe(false);
  });

  it('rejects a changed body, timestamp, or secret', () => {
    expect(verify(good, now, 300, new TextEncoder().encode('{"kind":"call_denieD"}'))).toBe(false);
    expect(verify(good, now, 300, body, '1700000001')).toBe(false);
    expect(verify(good, now, 300, body, ts, 'other-secret')).toBe(false);
  });

  it('enforces the replay window in both directions with an injected clock', () => {
    expect(verify(good, now + 300)).toBe(true);
    expect(verify(good, now - 300)).toBe(true);
    expect(verify(good, now + 301)).toBe(false);
    expect(verify(good, now - 301)).toBe(false);
  });

  it('rejects malformed headers', () => {
    const hex = good.slice(3);
    const cases = [
      '',
      hex, // no version
      `v2=${hex}`, // wrong version
      `V1=${hex}`,
      `v1=${hex}, v1=${hex}`, // duplicated
      `v1=${hex},v1=${hex}`,
      `v1=${hex} `,
      ` v1=${hex}`,
      `v1=${'z'.repeat(64)}`, // non-hex
      `v1=${hex.slice(1)}`, // too short
      `v1=${hex}0`, // too long
      `v1=${hex}\n`,
    ];
    for (const header of cases) expect(verify(header)).toBe(false);
  });

  it('rejects non-canonical timestamps and bad window arguments', () => {
    for (const t of ['', '-1', '+1700000000', '01700000000', '1700000000.0', '1e9', ' 1700000000', 'abc']) {
      expect(verifySignature(secret, body, t, signPayload(secret, body, t), now, 1e12)).toBe(false);
    }
    expect(verify(good, now, -1)).toBe(false);
    expect(verify(good, Number.NaN)).toBe(false);
    expect(verify(good, now, Number.NaN)).toBe(false);
  });

  it('returns false rather than throwing for non-string headers', () => {
    expect(verifySignature(secret, body, ts, undefined as unknown as string, now, 300)).toBe(false);
    expect(verifySignature(secret, body, ts, [good] as unknown as string, now, 300)).toBe(false);
  });

  it('never includes the secret in anything it returns', () => {
    expect(String(signPayload(secret, body, ts))).not.toContain(secret);
  });
});
