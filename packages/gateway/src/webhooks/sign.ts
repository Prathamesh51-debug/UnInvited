import { createHmac, timingSafeEqual } from 'node:crypto';

/** Header names sent with every delivery. */
export const SIGNATURE_HEADER = 'X-UnInvited-Signature';
export const TIMESTAMP_HEADER = 'X-UnInvited-Timestamp';

const SIGNATURE_VERSION = 'v1';
const SIGNATURE_PATTERN = /^v1=([0-9a-fA-F]{64})$/;
// Canonical decimal seconds: no sign, no leading zeros, at most 15 digits (safe integer range).
const TIMESTAMP_PATTERN = /^(?:0|[1-9][0-9]{0,14})$/;

type Bytes = Uint8Array | string;

function mac(secret: Bytes, bodyBytes: Uint8Array, timestamp: string): Buffer {
  return createHmac('sha256', secret)
    .update(timestamp, 'ascii')
    .update('.', 'ascii')
    .update(bodyBytes)
    .digest();
}

/**
 * Signs `timestamp + "." + bodyBytes` with HMAC-SHA256. `timestamp` is the sender's time in
 * seconds since the epoch as a decimal string. Returns `v1=<lowercase hex>`.
 */
export function signPayload(secret: Bytes, bodyBytes: Uint8Array, timestamp: string): string {
  return `${SIGNATURE_VERSION}=${mac(secret, bodyBytes, timestamp).toString('hex')}`;
}

/**
 * Returns true only when `header` is exactly one well-formed `v1=<64 hex>` value, `timestamp` is a
 * canonical decimal within `windowSeconds` of `nowSeconds` (either direction), and the signature
 * matches the secret, timestamp, and exact body bytes. Never throws and never echoes inputs.
 * `nowSeconds` is injected so callers and tests control the clock.
 */
export function verifySignature(
  secret: Bytes,
  bodyBytes: Uint8Array,
  timestamp: string,
  header: string,
  nowSeconds: number,
  windowSeconds: number,
): boolean {
  if (typeof header !== 'string' || typeof timestamp !== 'string') return false;
  if (!Number.isFinite(nowSeconds) || !Number.isFinite(windowSeconds) || windowSeconds < 0) return false;
  if (!TIMESTAMP_PATTERN.test(timestamp)) return false;
  // One anchored pattern rejects duplicates ("v1=a, v1=b"), other versions, non-hex, and wrong length.
  const match = SIGNATURE_PATTERN.exec(header);
  if (!match) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > windowSeconds) return false;
  const given = Buffer.from(match[1] as string, 'hex');
  const expected = mac(secret, bodyBytes, timestamp);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
