import { classifyAddress, type AddressVerdict } from './ssrf.js';

/**
 * TEST ONLY. Not exported from the package index and never read from the environment.
 * Returns a classifier that also allows the given exact addresses (for example `127.0.0.1`, so a
 * connector test can reach an in-process server). Production sources must not import this file.
 */
export function testOnlyAllowAddress(allowed: readonly string[]): (ip: string) => AddressVerdict {
  const set = new Set(allowed);
  return (ip: string): AddressVerdict => (set.has(ip) ? { allowed: true } : classifyAddress(ip));
}
