import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createHostedPolicy } from '../../src/hosted/policy.js';
import { PolicyError } from '../../src/upstream-policy.js';

const policy = createHostedPolicy();
const ok = (u: string): boolean => {
  try {
    policy.parseUrl(u);
    return true;
  } catch (e) {
    if (e instanceof PolicyError) return false;
    throw e;
  }
};
const reasonOf = (u: string): string | undefined => {
  try {
    policy.parseUrl(u);
    return undefined;
  } catch (e) {
    return e instanceof PolicyError ? e.reason : 'other';
  }
};

describe('createHostedPolicy', () => {
  it('accepts https on 443 and 8443 with public hosts', () => {
    expect(ok('https://example.com/mcp')).toBe(true);
    expect(ok('https://example.com:443/mcp')).toBe(true);
    expect(ok('https://example.com:8443/mcp')).toBe(true);
    expect(ok('https://8.8.8.8/mcp')).toBe(true);
    expect(ok('https://[2606:4700:4700::1111]/mcp')).toBe(true);
  });

  it('has the documented limits', () => {
    expect(policy.connectTimeoutMs).toBe(5000);
    expect(policy.responseTimeoutMs).toBe(30000);
    expect(policy.maxResponseBytes).toBe(4 * 1024 * 1024);
  });

  it('denies non-https schemes, including stdio-like ones', () => {
    for (const u of ['http://example.com/', 'ftp://example.com/', 'file:///etc/passwd', 'stdio://node', 'uninvited-demo://crypt-files']) {
      expect(reasonOf(u)).toBe('scheme_denied');
    }
    expect(reasonOf('not a url')).toBe('scheme_denied');
  });

  it('denies userinfo', () => {
    expect(reasonOf('https://user:pw@example.com/')).toBe('userinfo_denied');
    expect(reasonOf('https://user@example.com/')).toBe('userinfo_denied');
  });

  it('denies other ports', () => {
    for (const p of [80, 8080, 22, 444, 65535]) expect(reasonOf(`https://example.com:${p}/`)).toBe('host_denied');
  });

  it('denies reserved IP literals and local names', () => {
    for (const u of [
      'https://127.0.0.1/', 'https://10.1.2.3/', 'https://169.254.169.254/', 'https://100.100.100.200/',
      'https://[::1]/', 'https://[::ffff:127.0.0.1]/', 'https://[fd00:ec2::254]/', 'https://[64:ff9b::7f00:1]/',
      'https://localhost/', 'https://LOCALHOST:8443/', 'https://a.localhost/', 'https://printer.local/',
      'https://db.internal/', 'https://host.localdomain/',
    ]) {
      expect(reasonOf(u), u).toBe('host_denied');
    }
  });

  it('rejects non-canonical IP literals as URLs instead of rewriting them', () => {
    for (const u of [
      'https://2130706433/', 'https://0177.0.0.1/', 'https://0x7f.1/', 'https://0x7f.0.0.1/', 'https://127.1/',
      'https://127.0.1/', 'https://134744072/', 'https://0x08080808/', 'https://8.8.8.8./', 'https://08.8.8.8/',
      'https://%31%32%37.0.0.1/', 'https://foo.1/', 'https://localhost./', 'https://１２７.0.0.1/',
      'https://user@2130706433/', 'https://2130706433\\@example.com/',
    ]) {
      expect(ok(u), u).toBe(false);
    }
  });

  it('rejects whitespace and control characters in the URL text', () => {
    expect(ok('https://exa mple.com/')).toBe(false);
    expect(ok('https://example.com/\n')).toBe(false);
    expect(ok('https://127.0.\t0.1/')).toBe(false);
  });

  it('checkUrl alone also denies reserved literals', () => {
    expect(() => policy.checkUrl(new URL('https://2130706433/'))).toThrow(PolicyError);
    expect(() => policy.checkUrl(new URL('https://example.com/'))).not.toThrow();
  });
});

describe('hygiene', () => {
  const read = (f: string): string => readFileSync(new URL(`../../src/hosted/${f}`, import.meta.url), 'utf8');
  it('ssrf.ts and policy.ts read no process.env and do not import test-support', () => {
    for (const f of ['ssrf.ts', 'policy.ts']) {
      const src = read(f);
      expect(src, f).not.toMatch(/process\.env|import\.meta\.env/);
      expect(src, f).not.toMatch(/test-support/);
    }
  });
});
