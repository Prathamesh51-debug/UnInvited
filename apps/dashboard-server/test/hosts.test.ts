import { describe, it, expect } from 'vitest';
import { hostAllowed, originAllowed, parseHostPort } from '../src/hosts.js';

describe('hostAllowed', () => {
  const list = ['example.com', 'localhost:3000', '[::1]'];

  it('matches case-insensitively, with any port when the entry has none', () => {
    expect(hostAllowed('EXAMPLE.com', list)).toBe(true);
    expect(hostAllowed('example.com:8443', list)).toBe(true);
    expect(hostAllowed('example.com.', list)).toBe(true);
    expect(hostAllowed('[::1]:8080', list)).toBe(true);
  });

  it('requires the exact port when the entry has one', () => {
    expect(hostAllowed('localhost:3000', list)).toBe(true);
    expect(hostAllowed('localhost:3001', list)).toBe(false);
    expect(hostAllowed('localhost', list)).toBe(false);
  });

  it('rejects absent, empty, malformed, and lookalike hosts', () => {
    for (const h of [undefined, '', 'evil-example.com', 'example.com.evil.net', 'example.com@evil.net', 'a b', 'example.com:99999', '::1', 'example.com:'])
      expect(hostAllowed(h, list)).toBe(false);
  });

  it('never matches with an empty list or malformed entries', () => {
    expect(hostAllowed('example.com', [])).toBe(false);
    expect(hostAllowed('example.com', ['', 'exa mple.com'])).toBe(false);
  });

  it('parses parts', () => {
    expect(parseHostPort('Foo.Bar:80')).toEqual({ hostname: 'foo.bar', port: 80 });
  });
});

describe('originAllowed', () => {
  const list = ['example.com', 'localhost:3000'];
  it('lets an absent Origin pass', () => expect(originAllowed(undefined, list)).toBe(true));
  it('matches the effective default port without relaxing the Host header check', () => {
    expect(originAllowed('https://example.com', ['example.com:443'])).toBe(true);
    expect(originAllowed('http://example.com', ['example.com:80'])).toBe(true);
    expect(originAllowed('http://example.com', ['example.com:443'])).toBe(false);
    expect(hostAllowed('example.com', ['example.com:443'])).toBe(false);
  });
  it('accepts an origin rather than a URL with a route, query, or fragment', () => {
    for (const origin of ['https://example.com/docs', 'https://example.com?help', 'https://example.com#top']) {
      expect(originAllowed(origin, list)).toBe(false);
    }
  });
  it('checks the host of a present Origin', () => {
    expect(originAllowed('https://example.com', list)).toBe(true);
    expect(originAllowed('http://localhost:3000', list)).toBe(true);
    expect(originAllowed('http://localhost:3001', list)).toBe(false);
    expect(originAllowed('https://evil.net', list)).toBe(false);
    expect(originAllowed('https://example.com.evil.net', list)).toBe(false);
  });
  it('rejects null, junk, other schemes, and credentials', () => {
    for (const o of ['null', '', 'not a url', 'file://example.com', 'https://user@example.com'])
      expect(originAllowed(o, list)).toBe(false);
  });
});
