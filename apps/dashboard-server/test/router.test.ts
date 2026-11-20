import { describe, it, expect } from 'vitest';
import { createRouter } from '../src/router.js';

const router = createRouter([
  { method: 'GET', pattern: '/healthz', value: 'health' },
  { method: 'POST', pattern: '/api/sandbox', value: 'create' },
  { method: 'POST', pattern: '/api/sandbox/:id/scenario/:name', value: 'run' },
  { method: 'GET', pattern: '/api/sandbox/:id/events', value: 'events' },
]);

describe('router', () => {
  it('matches and extracts params', () => {
    const m = router.match('POST', '/api/sandbox/abc/scenario/legit-delegation');
    expect(m).toMatchObject({ kind: 'match', params: { id: 'abc', name: 'legit-delegation' }, route: { value: 'run' } });
  });

  it('returns 405 with the allowed methods for a known path', () => {
    expect(router.match('GET', '/api/sandbox')).toEqual({ kind: 'method_not_allowed', allow: ['POST'] });
    expect(router.match('DELETE', '/healthz')).toEqual({ kind: 'method_not_allowed', allow: ['GET'] });
  });

  it('returns not_found for unknown, short, long, trailing-slash, empty-param, and bad-escape paths', () => {
    for (const p of ['/', '/nope', '/api/sandbox/abc', '/api/sandbox/abc/events/x', '/healthz/', '/api/sandbox//events', '/api/sandbox/%E0%A4%A/events', 'healthz'])
      expect(router.match('GET', p)).toEqual({ kind: 'not_found' });
  });

  it('decodes params', () => {
    expect(router.match('GET', '/api/sandbox/a%20b/events')).toMatchObject({ params: { id: 'a b' } });
  });
});
