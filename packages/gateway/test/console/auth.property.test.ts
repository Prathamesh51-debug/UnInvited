import { request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { ConsoleBackend } from '../../src/console/backend.js';
import { createRoutes } from '../../src/console/routes.js';
import { startConsoleServer } from '../../src/console/server.js';
import type { ConsoleServer } from '../../src/console/server.js';
import { createSessionStore } from '../../src/console/session.js';

// Spy backend: every property access that is called records itself; the test fails if anything was recorded.
const calls: string[] = [];
function spy(path: string): unknown {
  const fn = (): never => {
    calls.push(path);
    throw new Error(`backend called: ${path}`);
  };
  return new Proxy(fn, {
    get: (_t, prop) => (typeof prop === 'string' ? spy(`${path}.${prop}`) : undefined),
    apply: () => fn(),
  });
}
const spyBackend = spy('backend') as ConsoleBackend;

interface Res {
  status: number;
}

function send(
  s: ConsoleServer,
  method: string,
  path: string,
  authorization: string | undefined,
  payload: string | undefined,
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (authorization !== undefined) headers['Authorization'] = authorization;
    if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(payload));
    }
    const req = request({ host: '127.0.0.1', port: s.port, method, path, headers, agent: false }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode ?? 0 }));
    });
    req.setTimeout(5000, () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
    req.end(payload);
  });
}

async function exchange(s: ConsoleServer, secret: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ secret });
    const req = request(
      {
        host: '127.0.0.1',
        port: s.port,
        method: 'POST',
        path: '/api/session',
        agent: false,
        headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          try {
            resolve((JSON.parse(Buffer.concat(chunks).toString('utf8')) as { session: string }).session);
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.setTimeout(5000, () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
    req.end(payload);
  });
}

const assetsDir = fileURLToPath(new URL('./does-not-exist/', import.meta.url));
const big = { max: 1_000_000_000, windowMs: 60_000 };

let clock = 1_000_000;
let a: ConsoleServer;
let b: ConsoleServer;
let expiredSession = '';
let otherSession = '';

beforeAll(async () => {
  a = await startConsoleServer({
    backend: spyBackend,
    assetsDir,
    log: () => {},
    now: () => clock,
    rateLimit: big,
    sessions: { sessionTtlMs: 1000, maxFailures: 1_000_000_000 },
  });
  b = await startConsoleServer({ backend: spyBackend, assetsDir, log: () => {}, rateLimit: big });
  expiredSession = await exchange(a, a.secret);
  clock += 5000; // past the TTL, so that session is now expired
  otherSession = await exchange(b, b.secret);
});

afterAll(async () => {
  await a?.close();
  await b?.close();
});

const routes = createRoutes({ sessions: createSessionStore() });

const segment = fc.oneof(
  fc.constantFrom('..', '.', '', '%2e%2e', '%2E%2E', '%2F', '%2f', '%5C', '%252F', '%00', '..%2f..', 'a%2Fb', '%'),
  fc.string({ maxLength: 12 }).map((s) => encodeURIComponent(s)),
  fc.stringMatching(/^[A-Za-z0-9_-]{1,12}$/),
);

function fill(pattern: string, seg: string[]): string {
  let i = 0;
  return pattern
    .split('/')
    .map((p) => (p.startsWith(':') ? (seg[i++ % seg.length] ?? 'x') : p))
    .join('/');
}

const pathArb = fc.oneof(
  // Every route in the real table, so new routes are covered automatically.
  fc
    .tuple(fc.constantFrom(...routes), fc.array(segment, { minLength: 1, maxLength: 3 }), fc.constantFrom('', '/', '?x=1', '/..'))
    .map(([route, seg, tail]) => ({ route: route.method, path: fill(route.pattern, seg) + tail })),
  // Free-form paths under and around /api, including traversal forms.
  fc
    .tuple(fc.constantFrom('/api', '/api/..', '//api', '/API', '/api%2Finfo'), fc.array(segment, { maxLength: 4 }))
    .map(([root, seg]) => ({ route: undefined, path: [root, ...seg].join('/') })),
);

const methodArb = fc.constantFrom('GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD', 'PROPFIND');

const tokenText = fc.stringMatching(/^[A-Za-z0-9_-]{0,64}$/);

const authArb = fc.oneof(
  fc.constant(undefined),
  fc.constantFrom('', 'Bearer', 'Bearer ', 'Bearer  ', 'Bearer a b', 'Basic', ' Bearer x'),
  fc.constantFrom('Bearer', 'bearer', 'BEARER', 'Basic', 'Token', 'Digest', 'Negotiate').chain((scheme) =>
    fc.oneof(
      fc.constant(`${scheme} ${expiredSession}`),
      fc.constant(`${scheme} ${otherSession}`),
      fc.constant(`${scheme} ${a.secret}`),
      tokenText.map((t) => `${scheme} ${t}`),
    ),
  ),
  fc.constant('').map(() => `Bearer ${expiredSession}`),
  fc.constant('').map(() => `Bearer ${otherSession}`),
  fc.constant('').map(() => `Bearer ${a.secret}`),
  fc.nat(63).map((n) => `Bearer ${expiredSession.slice(0, n)}`),
  fc.constant('').map(() => `Bearer ${expiredSession} extra`),
  tokenText.map((t) => `Bearer ${t}`),
);

const bodyArb = fc.oneof(
  fc.constant(undefined),
  fc.jsonValue({ maxDepth: 2 }).map((v) => JSON.stringify(v)),
  fc.constant('{"secret":"nope"}'),
);

describe('console auth', () => {
  it('sanity: a live session does reach the backend, so the spy can fail', async () => {
    const s = await startConsoleServer({ backend: { info: async () => ({}) } as unknown as ConsoleBackend, assetsDir, log: () => {} });
    try {
      const session = await exchange(s, s.secret);
      expect((await send(s, 'GET', '/api/info', `Bearer ${session}`, undefined)).status).toBe(200);
    } finally {
      await s.close();
    }
  }, 30_000);

  // Feature: local-console, Property 1: No session, no success
  // **Validates: Requirements 2.2, 2.6**
  it('Property 1: No session, no success', async () => {
    calls.length = 0;
    await fc.assert(
      fc.asyncProperty(methodArb, pathArb, authArb, bodyArb, async (rawMethod, p, auth, body) => {
        const method = p.route !== undefined && body === undefined && rawMethod === 'GET' ? p.route : rawMethod;
        const res = await send(a, method, p.path, auth, body);
        const exchangeRoute = method === 'POST' && p.path.split('?')[0] === '/api/session';
        const raw = p.path.split('?')[0] as string;
        const isApi = raw === '/api' || raw.startsWith('/api/');
        if (exchangeRoute) expect([400, 401]).toContain(res.status);
        else if (isApi) expect(res.status).toBe(401);
        // Not an API path (e.g. `//api`, `/API`, `/api%2Finfo`): static handling, never the backend, never a 2xx
        // here because no assets are built.
        else expect([404, 405]).toContain(res.status);
        expect(calls).toEqual([]);
      }),
    );
  }, 300_000);

  it('Property 1: every route but the session exchange is non-public in the table', () => {
    const open = routes.filter((r) => r.public).map((r) => `${r.method} ${r.pattern}`);
    expect(open).toEqual(['POST /api/session']);
  });
});
