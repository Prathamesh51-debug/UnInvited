import { describe, it, expect } from 'vitest';
import { createRateLimiter } from '../src/rate-limit.js';

describe('rate limiter', () => {
  it('admits the capacity, then denies with Retry-After in whole seconds', () => {
    let t = 0;
    const l = createRateLimiter({ now: () => t });
    for (let i = 0; i < 5; i++) expect(l.take('create', 'ip').ok).toBe(true);
    expect(l.take('create', 'ip')).toEqual({ ok: false, retryAfterSeconds: 12 });
  });

  it('refills over time', () => {
    let t = 0;
    const l = createRateLimiter({ now: () => t });
    for (let i = 0; i < 5; i++) l.take('create', 'ip');
    t = 11_999;
    expect(l.take('create', 'ip').ok).toBe(false);
    t = 12_000;
    expect(l.take('create', 'ip').ok).toBe(true);
    expect(l.take('create', 'ip').ok).toBe(false);
  });

  it('keeps groups and IPs apart', () => {
    const l = createRateLimiter({ now: () => 0 });
    for (let i = 0; i < 5; i++) l.take('create', 'a');
    expect(l.take('create', 'a').ok).toBe(false);
    expect(l.take('create', 'b').ok).toBe(true);
    expect(l.take('run', 'a').ok).toBe(true);
  });

  it('throws on an unknown group', () => {
    expect(() => createRateLimiter({ now: () => 0 }).take('nope', 'a')).toThrow(RangeError);
  });

  it('evicts buckets that have been full for over a minute', () => {
    let t = 0;
    const l = createRateLimiter({ now: () => t });
    l.take('create', 'a'); // 4 tokens left, full again after 12 s
    expect(l.size()).toBe(1);
    t = 12_000 + 60_000;
    expect(l.sweep()).toBe(0);
    t += 1;
    expect(l.sweep()).toBe(1);
    expect(l.size()).toBe(0);
  });

  it('keeps at most maxBuckets, dropping the least recently used', () => {
    const l = createRateLimiter({ now: () => 0, maxBuckets: 3 });
    for (const ip of ['a', 'b', 'c', 'd']) l.take('create', ip);
    expect(l.size()).toBe(3);
  });

  it('caps the default at 10000', () => {
    const l = createRateLimiter({ now: () => 0 });
    for (let i = 0; i < 10_050; i++) l.take('create', `ip${i}`);
    expect(l.size()).toBe(10_000);
  });
});
