import { request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { ConsoleBackend } from '../../src/console/backend.js';
import { createRoutes, statusForCode } from '../../src/console/routes.js';
import { startConsoleServer } from '../../src/console/server.js';
import type { ConsoleServer } from '../../src/console/server.js';
import { createSessionStore } from '../../src/console/session.js';
import { APPROVAL_ROUTES, ConsoleError } from '../../src/console/types.js';

const settings = { rules: [{ tool: 'a/*', resourcePrefix: '/hr/' }], holdMs: 2000, graceMs: 6000, maxPending: 5 };

function fake() {
  const calls: Array<[string, unknown[]]> = [];
  const state: { fail?: ConsoleError } = {};
  const rec =
    (name: string, result: unknown) =>
    async (...args: unknown[]) => {
      calls.push([name, args]);
      if (state.fail) throw state.fail;
      return result;
    };
  const backend = {
    approvals: {
      list: rec('list', { pending: [] }),
      decide: rec('decide', { id: 'i', decision: 'allow' }),
      getSettings: rec('getSettings', settings),
      setSettings: rec('setSettings', settings),
    },
  } as unknown as ConsoleBackend;
  return { backend, calls, state };
}

function send(s: ConsoleServer, method: string, path: string, session?: string, body?: unknown) {
  return new Promise<{ status: number; text: string; cookie: unknown }>((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (session) headers['Authorization'] = `Bearer ${session}`;
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(payload));
    }
    const req = request({ host: '127.0.0.1', port: s.port, method, path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8'), cookie: res.headers['set-cookie'] }),
      );
    });
    req.on('error', reject);
    req.end(payload);
  });
}

let server: ConsoleServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function boot(f: ReturnType<typeof fake>) {
  server = await startConsoleServer({
    backend: f.backend,
    assetsDir: fileURLToPath(new URL('./does-not-exist/', import.meta.url)),
    log: () => {},
  });
  const ex = await send(server, 'POST', '/api/session', undefined, { secret: server.secret });
  return { s: server, session: (JSON.parse(ex.text) as { session: string }).session };
}

const decidePath = APPROVAL_ROUTES.decide.path.replace(':id', 'abc');

describe('approval routes', () => {
  it('registers every APPROVAL_ROUTES pair', () => {
    const routes = createRoutes({ sessions: createSessionStore() });
    for (const r of Object.values(APPROVAL_ROUTES)) {
      expect(routes.some((x) => x.method === r.method && x.pattern === r.path && x.public !== true)).toBe(true);
    }
  });

  it('serves the four routes with no cookie and wires arguments', async () => {
    const f = fake();
    const { s, session } = await boot(f);
    const list = await send(s, 'GET', '/api/approvals', session);
    expect([list.status, list.cookie]).toEqual([200, undefined]);
    expect((await send(s, 'GET', '/api/approvals/rules', session)).status).toBe(200);
    expect((await send(s, 'PUT', '/api/approvals/rules', session, settings)).status).toBe(200);
    expect((await send(s, 'POST', decidePath, session, { decision: 'deny' })).status).toBe(200);
    expect(f.calls.map((c) => c[0])).toEqual(['list', 'getSettings', 'setSettings', 'decide']);
    expect(f.calls[3]?.[1]).toEqual(['abc', 'deny']);
    expect(f.calls[2]?.[1]).toEqual([settings]);
  });

  it('requires the session bearer on all four routes', async () => {
    const f = fake();
    const { s } = await boot(f);
    for (const [m, p] of [['GET', '/api/approvals'], ['GET', '/api/approvals/rules'], ['PUT', '/api/approvals/rules'], ['POST', decidePath]]) {
      expect((await send(s, m as string, p as string, undefined, {})).status).toBe(401);
    }
    expect(f.calls).toEqual([]);
  });

  it('rejects bad bodies with invalid_input before the backend', async () => {
    const f = fake();
    const { s, session } = await boot(f);
    const bads: Array<[string, string, unknown]> = [
      ['POST', decidePath, { decision: 'maybe' }],
      ['POST', decidePath, {}],
      ['POST', decidePath, { decision: 'allow', extra: 1 }],
      ['POST', decidePath, [1]],
      ['PUT', '/api/approvals/rules', { ...settings, holdMs: 5 }],
      ['PUT', '/api/approvals/rules', { ...settings, surprise: true }],
      ['PUT', '/api/approvals/rules', { rules: [{ tool: 'no-slash' }] }],
    ];
    for (const [m, p, b] of bads) {
      const r = await send(s, m, p, session, b);
      expect([m, p, r.status, r.text]).toEqual([m, p, 400, '{"error":"invalid_input"}']);
    }
    expect(f.calls).toEqual([]);
  });

  it('maps not_found to 404 and conflict to 409', async () => {
    const f = fake();
    const { s, session } = await boot(f);
    for (const [code, status] of [['not_found', 404], ['conflict', 409]] as const) {
      f.state.fail = new ConsoleError(code, 418);
      const r = await send(s, 'POST', decidePath, session, { decision: 'allow' });
      expect([r.status, r.text]).toEqual([status, JSON.stringify({ error: code })]);
      expect(statusForCode(code)).toBe(status);
    }
  });

  it('accepts approval as an audit kind', async () => {
    const f = fake();
    (f.backend as unknown as { auditHistory: unknown }).auditHistory = async () => [];
    const { s, session } = await boot(f);
    expect((await send(s, 'GET', '/api/audit?kind=approval', session)).status).toBe(200);
  });
});
