import { describe, expect, it } from 'vitest';
import { PolicyError, defaultUpstreamPolicy, type PolicyReason } from '../src/upstream-policy.js';

const policy = defaultUpstreamPolicy();
function reasonOf(url: string): PolicyReason | undefined {
  try {
    policy.checkUrl(new URL(url));
    return undefined;
  } catch (e) {
    if (e instanceof PolicyError) return e.reason;
    throw e;
  }
}

describe('defaultUpstreamPolicy', () => {
  it('has the documented limits', () => {
    expect(policy.connectTimeoutMs).toBe(5000);
    expect(policy.responseTimeoutMs).toBe(30000);
    expect(policy.maxResponseBytes).toBe(8 * 1024 * 1024);
  });
  it('accepts https, and http on loopback hosts', () => {
    expect(reasonOf('https://example.com/mcp')).toBeUndefined();
    expect(reasonOf('http://127.0.0.1:8080/mcp')).toBeUndefined();
    expect(reasonOf('http://localhost/mcp')).toBeUndefined();
    expect(reasonOf('http://[::1]:3000/mcp')).toBeUndefined();
  });
  it('rejects a non-http(s) scheme', () => {
    expect(reasonOf('ftp://example.com/')).toBe('scheme_denied');
  });
  it('rejects userinfo', () => {
    expect(reasonOf('https://user:pass@example.com/')).toBe('userinfo_denied');
  });
  it('rejects http on a non-loopback host', () => {
    expect(reasonOf('http://example.com/')).toBe('host_denied');
  });
  it('exposes the timeout and size reasons on PolicyError', () => {
    for (const r of ['connect_timeout', 'response_timeout', 'response_too_large'] as const) {
      expect(new PolicyError(r, 'x').reason).toBe(r);
    }
  });
});
