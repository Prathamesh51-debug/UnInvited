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
    if (url.pathname === '/watch') return new Response('<html></html>', { status: 200 });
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

/** A hosted deployment whose /mcp answers allow or deny per path as the property chooses. */
function hostedFetch(allowedOk: boolean, deniedOk: boolean): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? 'GET';
    if (url.pathname === '/api/hosted/status') return json({ hosted: true, ephemeral: true });
    if (url.pathname === '/api/workspaces' && method === 'POST') return json({ id: 'w'.repeat(16), key: 'uiw1.secretish' }, 201);
    if (url.pathname === '/api/ws/demo') return json({ identityId: 'id1' }, 201);
    if (url.pathname.endsWith('/identity/approve')) return new Response(null, { status: 204 });
    if (url.pathname === '/api/ws/servers/demo/tools') return json([{ name: 'read_file', fingerprint: 'f' }]);
    if (url.pathname.endsWith('/tools/read_file/approve')) return json({});
    if (url.pathname.endsWith('/resources/read_file')) return json({});
    if (url.pathname === '/api/ws/invitations') return json({ token: 'tok-secret' }, 201);
    if (url.pathname.startsWith('/mcp/')) {
      const path = JSON.parse(String(init?.body)).params.arguments.path as string;
      const allowed = path.startsWith('/case/42/') ? allowedOk : !deniedOk;
      return json({ jsonrpc: '2.0', id: 1, result: allowed ? { content: [] } : { isError: true, content: [] } });
    }
    return stubFetch(['path-traversal', 'a', 'b', 'c', 'd'], ['DENY'])(input, init);
  }) as typeof fetch;
}

describe('smoke property', () => {
  // Feature: hosted-mode, smoke: the hosted call checks follow the gateway verdicts
  it('hosted call checks follow the gateway verdicts and never print secrets', async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.boolean(), async (allowedOk, deniedOk) => {
        const results = await runSmoke('https://example.test', { fetchImpl: hostedFetch(allowedOk, deniedOk), timeoutMs: 1000 });
        const byName = new Map(results.map((r) => [r.name, r.ok]));
        expect(byName.get('hosted-call-allowed')).toBe(allowedOk);
        expect(byName.get('hosted-call-denied')).toBe(deniedOk);
        expect(JSON.stringify(results)).not.toMatch(/secretish|tok-secret/);
      }),
    );
  });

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
