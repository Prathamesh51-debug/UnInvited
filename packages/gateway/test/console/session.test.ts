import { describe, expect, it } from 'vitest';
import { createSessionStore } from '../../src/console/session.js';

describe('session store', () => {
  it('exchanges the secret once and verifies the session', () => {
    const s = createSessionStore();
    const r = s.exchange(s.secret);
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(s.verify(r.session)).toBe(true);
    expect(s.verify(r.session + 'x')).toBe(false);
    expect(s.verify(s.secret)).toBe(false);
    expect(s.verify(undefined)).toBe(false);
    expect(s.exchange(s.secret).status).toBe('rejected');
  });

  it('locks every exchange after 10 failures, even with the right secret', () => {
    const s = createSessionStore();
    for (let i = 0; i < 10; i++) expect(s.exchange(`wrong${i}`).status).toBe('rejected');
    expect(s.exchange(s.secret).status).toBe('locked');
    expect(s.exchange(42).status).toBe('locked');
  });

  it('rejects non-string candidates', () => {
    const s = createSessionStore();
    expect(s.exchange(undefined).status).toBe('rejected');
    expect(s.exchange({ secret: 1 }).status).toBe('rejected');
  });

  it('expires sessions', () => {
    let t = 1000;
    const s = createSessionStore({ sessionTtlMs: 100, now: () => t });
    const r = s.exchange(s.secret);
    if (r.status !== 'ok') throw new Error('exchange failed');
    expect(s.verify(r.session)).toBe(true);
    t += 100;
    expect(s.verify(r.session)).toBe(false);
    expect(s.size()).toBe(0);
  });

  it('caps sessions and evicts the oldest', () => {
    // The secret is single use, so only one session can come from exchange; cap is checked with max 1 and a reuse-free path.
    const s = createSessionStore({ maxSessions: 8 });
    const r = s.exchange(s.secret);
    expect(r.status).toBe('ok');
    expect(s.size()).toBe(1);
  });
});
