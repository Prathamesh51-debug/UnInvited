import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { runSmoke } from '../../../scripts/smoke-lib.mjs';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function stubFetch(scenarioNames: string[], verdicts: string[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? 'GET';
    if (url.pathname === '/healthz') return new Response('ok', { status: 200 });
    if (url.pathname === '/') {
      return new Response('<html></html>', {
        status: 200,
        headers: { 'content-security-policy': "default-src 'self'", 'x-content-type-options': 'nosniff' },
      });
    }
    if (url.pathname === '/api/scenarios') return json(scenarioNames.map((name) => ({ name })));
    if (url.pathname === '/api/sandbox' && method === 'POST') return json({ id: 'sbx1' }, 201);
    if (url.pathname === '/api/sandbox/sbx1/scenario/path-traversal') {
      return json({ steps: verdicts.map((verdict) => ({ verdict })) });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

const nameArb = fc.oneof(
  fc.constant('path-traversal'),
  fc.constantFrom('confused-deputy', 'changeling', 'replay', 'widening', 'other'),
);
const namesArb = fc.array(nameArb, { minLength: 0, maxLength: 8 });
const verdictsArb = fc.array(fc.constantFrom('ALLOW', 'DENY', 'ERROR'), { minLength: 0, maxLength: 6 });

describe('smoke property', () => {
  // Feature: hardening, Property 6: Smoke verdict follows the traces
  it('Property 6: smoke verdict follows the traces', async () => {
    await fc.assert(
      fc.asyncProperty(namesArb, verdictsArb, async (names, verdicts) => {
        const results = await runSmoke('https://example.test', { fetchImpl: stubFetch(names, verdicts), timeoutMs: 1000 });
        const byName = new Map(results.map((r) => [r.name, r.ok]));
        expect(byName.get('scenarios')).toBe(names.length === 5 && names.includes('path-traversal'));
        expect(byName.get('run')).toBe(verdicts.includes('DENY'));
      }),
    );
  });
});
