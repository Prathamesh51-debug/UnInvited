import { request } from 'node:http';
import type { IncomingHttpHeaders, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConsoleBackend } from '../../src/console/backend.js';
import { startConsoleServer } from '../../src/console/server.js';
import type { ConsoleServer, ConsoleServerOptions } from '../../src/console/server.js';
import type { RouteContext } from '../../src/console/http.js';
import { createSessionStore } from '../../src/console/session.js';
import { createRoutes, statusForCode } from '../../src/console/routes.js';
import { ConsoleError } from '../../src/console/types.js';
import type { LiveEvent } from '../../src/console/types.js';

const TOKEN_TEXT = 'TOKEN-TEXT-SHOULD-NEVER-LOG';

interface Fake {
  backend: ConsoleBackend;
  calls: Array<[string, unknown[]]>;
  emit(e: unknown): void;
  listeners(): number;
  failWith?: ConsoleError | Error;
}

function fakeBackend(): Fake {
  const calls: Array<[string, unknown[]]> = [];
  const listeners = new Set<(e: LiveEvent) => void>();
  const fake: Fake = {
    calls,
    emit: (e) => listeners.forEach((l) => l(e as LiveEvent)),
    listeners: () => listeners.size,
    backend: undefined as unknown as ConsoleBackend,
  };
  const rec =
    (name: string, result: unknown) =>
    async (...args: unknown[]) => {
      calls.push([name, args]);
      if (fake.failWith) throw fake.failWith;
      return result;
    };
  const view = { alias: 'a' };
  fake.backend = {
    info: rec('info', { id: 'local' }),
    listServers: rec('listServers', [view]),
    refreshServer: rec('refreshServer', view),
    addHttpServer: rec('addHttpServer', view),
    removeServer: rec('removeServer', undefined),
    proposeStdioServer: rec('proposeStdioServer', { proposalId: 'p', commandLine: 'c', cwd: '/' }),
    confirmStdioServer: rec('confirmStdioServer', view),
    listTools: rec('listTools', []),
    approveIdentity: rec('approveIdentity', undefined),
    approveTool: rec('approveTool', { name: 't' }),
    listInvitations: rec('listInvitations', []),
    createInvitation: rec('createInvitation', { view: { id: 'i' }, token: TOKEN_TEXT }),
    narrowInvitation: rec('narrowInvitation', { view: { id: 'j' }, token: TOKEN_TEXT }),
    revokeInvitation: rec('revokeInvitation', { id: 'i', status: 'revoked' }),
    connectEntries: rec('connectEntries', {}),
    auditHistory: rec('auditHistory', []),
    usage: rec('usage', []),
    listResourceMappings: rec('listResourceMappings', []),
    setResourceMapping: rec('setResourceMapping', { tool: 't', arg: 'path' }),
    removeResourceMapping: rec('removeResourceMapping', undefined),
    approvals: {
      list: rec('approvals.list', { pending: [] }),
      decide: rec('approvals.decide', { id: 'x', decision: 'allow' }),
      getSettings: rec('approvals.getSettings', { rules: [], holdMs: 15000, graceMs: 60000, maxPending: 20 }),
      setSettings: rec('approvals.setSettings', { rules: [], holdMs: 15000, graceMs: 60000, maxPending: 20 }),
    },
    live: {
      configure: async (url: string, session?: string) => {
        calls.push(['live.configure', [url, session]]);
        return { status: 'connecting' };
      },
      disconnect: async () => ({ status: 'idle' }),
      status: async () => ({ status: 'idle' }),
      subscribe: async (fn: (e: LiveEvent) => void) => {
        calls.push(['live.subscribe', []]);
        listeners.add(fn);
        return () => void listeners.delete(fn);
      },
    },
  } as unknown as ConsoleBackend;
  return fake;
}

interface Res {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
}

function send(
  s: ConsoleServer,
  method: string,
  path: string,
  opts: { session?: string; body?: unknown; headers?: Record<string, string>; rawBody?: string } = {},
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { Host: `127.0.0.1:${s.port}`, ...opts.headers };
    if (opts.session) headers['Authorization'] = `Bearer ${opts.session}`;
    const payload = opts.rawBody ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
    if (payload !== undefined) {
      headers['Content-Type'] ??= 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(payload));
    }
    const req = request({ host: '127.0.0.1', port: s.port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }),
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

async function boot(fake: Fake, extra: Partial<ConsoleServerOptions> = {}) {
  const logs: string[] = [];
  server = await startConsoleServer({
    backend: fake.backend,
    assetsDir: fileURLToPath(new URL('./does-not-exist/', import.meta.url)),
    log: (l) => logs.push(l),
    ...extra,
  });
  const ex = await send(server, 'POST', '/api/session', { body: { secret: server.secret } });
  const session = (JSON.parse(ex.text) as { session: string }).session;
  return { s: server, session, logs };
}

describe('console routes', () => {
  it('disconnects a stalled live client and frees its stream slot', async () => {
    const fake = fakeBackend();
    const route = createRoutes({ sessions: createSessionStore(), maxLiveStreams: 1 })
      .find(({ pattern }) => pattern === '/api/live')!;
    const res = {
      writableLength: 0,
      destroyed: false,
      on: vi.fn<(event: string, listener: () => void) => void>(),
      end: vi.fn(),
      writeHead: vi.fn(),
      write: vi.fn(),
      destroy: vi.fn(() => { res.destroyed = true; }),
    };
    const ctx = { backend: fake.backend, res: res as unknown as ServerResponse } as RouteContext;

    expect(await route.handler(ctx)).toBe('handled');
    expect(fake.listeners()).toBe(1);
    res.writableLength = 256 * 1024;
    fake.emit({ kind: 'status', status: 'idle' });
    expect(res.write).toHaveBeenCalledTimes(1);
    expect(res.destroy).toHaveBeenCalledTimes(1);
    expect(fake.listeners()).toBe(0);
    const replacement = { ...res, destroyed: false, writableLength: 0 };
    const newContext = { ...ctx, res: replacement as unknown as ServerResponse };
    expect(await route.handler(newContext)).toBe('handled');
    expect(fake.listeners()).toBe(1);
    replacement.on.mock.calls.at(-1)?.[1]();
    expect(fake.listeners()).toBe(0);
  });

  it('serves every route to the matching backend method', async () => {
    const fake = fakeBackend();
    const { s, session } = await boot(fake);
    const cases: Array<[string, string, string, unknown, number]> = [
      ['GET', '/api/info', 'info', undefined, 200],
      ['GET', '/api/servers', 'listServers', undefined, 200],
      ['POST', '/api/servers', 'addHttpServer', { alias: 'a', url: 'http://127.0.0.1:1/' }, 201],
      ['DELETE', '/api/servers/a%20b', 'removeServer', undefined, 204],
      ['POST', '/api/servers/a/refresh', 'refreshServer', {}, 200],
      ['POST', '/api/servers/stdio/propose', 'proposeStdioServer', { alias: 'a', command: 'x' }, 200],
      ['POST', '/api/servers/stdio/confirm', 'confirmStdioServer', { proposalId: 'p', commandLine: 'x' }, 200],
      ['GET', '/api/servers/a/tools', 'listTools', undefined, 200],
      ['POST', '/api/servers/a/identity/approve', 'approveIdentity', { expectedId: 'id' }, 204],
      ['POST', '/api/servers/a/tools/t%2Fx/approve', 'approveTool', { expectedFingerprint: 'f' }, 200],
      ['GET', '/api/servers/a/resources', 'listResourceMappings', undefined, 200],
      ['PUT', '/api/servers/a/resources/t%2Fx', 'setResourceMapping', { arg: 'path' }, 200],
      ['DELETE', '/api/servers/a/resources/t', 'removeResourceMapping', undefined, 204],
      ['GET', '/api/invitations', 'listInvitations', undefined, 200],
      ['POST', '/api/invitations', 'createInvitation', { label: 'l' }, 201],
      ['POST', '/api/invitations/i1/narrow', 'narrowInvitation', { label: 'l', parentId: 'ignored' }, 201],
      ['POST', '/api/invitations/i1/revoke', 'revokeInvitation', {}, 200],
      ['GET', '/api/connect', 'connectEntries', undefined, 200],
      ['GET', '/api/usage', 'usage', undefined, 200],
      ['GET', '/api/audit?kind=call&tool=a%2Ft&limit=5', 'auditHistory', undefined, 200],
      ['POST', '/api/live/source', 'live.configure', { url: 'http://127.0.0.1:9/', session: 's' }, 200],
    ];
    for (const [method, path, name, body, status] of cases) {
      fake.calls.length = 0;
      const r = await send(s, method, path, { session, ...(body === undefined ? {} : { body }) });
      expect([path, r.status]).toEqual([path, status]);
      expect(fake.calls.map((c) => c[0])).toEqual([name]);
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.headers['set-cookie']).toBeUndefined();
    }
    // Argument wiring.
    fake.calls.length = 0;
    await send(s, 'POST', '/api/servers/a/tools/t%2Fx/approve', { session, body: { expectedFingerprint: 'f' } });
    expect(fake.calls[0]).toEqual(['approveTool', ['a', 't/x', 'f']]);
    fake.calls.length = 0;
    await send(s, 'POST', '/api/invitations/i1/narrow', { session, body: { label: 'l', parentId: 'evil' } });
    expect((fake.calls[0]?.[1][0] as { parentId: string }).parentId).toBe('i1');
    fake.calls.length = 0;
    await send(s, 'GET', '/api/audit?kind=call&tool=a%2Ft&limit=5', { session });
    expect(fake.calls[0]?.[1][0]).toEqual({ kind: 'call', tool: 'a/t', limit: 5 });
  });

  it('rejects bad input without calling the backend', async () => {
    const fake = fakeBackend();
    const { s, session } = await boot(fake);
    for (const [method, path, body] of [
      ['POST', '/api/servers/a/identity/approve', {}],
      ['POST', '/api/servers/stdio/confirm', { proposalId: 1 }],
      ['POST', '/api/servers', [1]],
      ['GET', '/api/audit?kind=bogus', undefined],
      ['GET', '/api/audit?limit=-1', undefined],
    ] as const) {
      const r = await send(s, method, path, { session, ...(body === undefined ? {} : { body }) });
      expect([path, r.status, r.text]).toEqual([path, 400, '{"error":"invalid_input"}']);
    }
    expect(fake.calls).toEqual([]);
  });

  it('validates acceptRisk strictly and passes it to the backend only when exactly true', async () => {
    const fake = fakeBackend();
    const { s, session } = await boot(fake);
    const url = '/api/servers/a/tools/t/approve';
    for (const body of [
      { expectedFingerprint: 'f', acceptRisk: 'true' },
      { expectedFingerprint: 'f', acceptRisk: 1 },
      { expectedFingerprint: 'f', acceptRisk: null },
      { expectedFingerprint: 'f', extra: true },
    ]) {
      const r = await send(s, 'POST', url, { session, body });
      expect([r.status, r.text]).toEqual([400, '{"error":"invalid_input"}']);
    }
    expect(fake.calls).toEqual([]);

    await send(s, 'POST', url, { session, body: { expectedFingerprint: 'f', acceptRisk: true } });
    expect(fake.calls[0]).toEqual(['approveTool', ['a', 't', 'f', true]]);
    fake.calls.length = 0;
    await send(s, 'POST', url, { session, body: { expectedFingerprint: 'f', acceptRisk: false } });
    expect(fake.calls[0]).toEqual(['approveTool', ['a', 't', 'f']]);

    fake.failWith = new ConsoleError('risk_not_accepted', 409);
    const refused = await send(s, 'POST', url, { session, body: { expectedFingerprint: 'f' } });
    expect([refused.status, refused.text]).toEqual([409, '{"error":"risk_not_accepted"}']);
  });

  it('maps ConsoleError codes to statuses in one table and hides other errors', async () => {
    const fake = fakeBackend();
    const { s, session } = await boot(fake);
    const table: Array<[ConstructorParameters<typeof ConsoleError>[0], number]> = [
      ['not_found', 404],
      ['conflict', 409],
      ['changed_since_viewed', 409],
      ['identity_not_approved', 409],
      ['policy_denied', 403],
      ['upstream_unreachable', 502],
      ['registry_unreadable', 500],
      ['expiry_invalid', 400],
    ];
    for (const [code, status] of table) {
      // The status carried by the error is ignored: the table decides.
      fake.failWith = new ConsoleError(code, 418);
      const r = await send(s, 'GET', '/api/servers', { session });
      expect([code, r.status, r.text]).toEqual([code, status, JSON.stringify({ error: code })]);
      expect(statusForCode(code)).toBe(status);
    }
    fake.failWith = new Error('secret path C:\\keys\\root.key');
    const r = await send(s, 'GET', '/api/servers', { session });
    expect([r.status, r.text]).toEqual([500, '{"error":"internal"}']);
  });

  it('checks Host and Origin first, then the session, then routes', async () => {
    const fake = fakeBackend();
    const { s, session } = await boot(fake);
    expect((await send(s, 'GET', '/api/info', { session, headers: { Host: 'evil.test' } })).status).toBe(403);
    expect((await send(s, 'GET', '/api/info', { session, headers: { Origin: 'http://evil.test' } })).status).toBe(403);
    expect((await send(s, 'GET', '/api/info', { headers: { Origin: 'http://evil.test' } })).status).toBe(403);
    expect((await send(s, 'GET', '/api/info')).status).toBe(401);
    expect((await send(s, 'GET', '/api/nope')).status).toBe(401);
    expect((await send(s, 'GET', '/api/nope', { session })).status).toBe(404);
    const wrongMethod = await send(s, 'PUT', '/api/servers', { session });
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers['allow']).toBe('GET, POST');
    expect(
      (await send(s, 'POST', '/api/servers', { session, rawBody: '{}', headers: { 'Content-Type': 'text/plain' } })).status,
    ).toBe(415);
    expect((await send(s, 'POST', '/api/servers', { session, rawBody: '{' })).status).toBe(400);
    expect((await send(s, 'POST', '/api/servers', { session, rawBody: 'x'.repeat(70 * 1024) })).status).toBe(413);
    // The body is read before auth, but a bad body with no session never reaches the backend.
    expect(fake.calls).toEqual([]);
  });

  it('exchanges the secret once and locks out after failures', async () => {
    const fake = fakeBackend();
    const { s } = await boot(fake, { sessions: { maxFailures: 2 } });
    expect((await send(s, 'POST', '/api/session', { body: { secret: s.secret } })).status).toBe(401);
    expect((await send(s, 'POST', '/api/session', { body: {} })).status).toBe(401);
    expect((await send(s, 'POST', '/api/session', { body: { secret: 'x' } })).status).toBe(429);
  });

  it('rate limits after the guard', async () => {
    const fake = fakeBackend();
    const { s, session } = await boot(fake, { rateLimit: { max: 4, windowMs: 60_000 } });
    // One request was used by the session exchange.
    expect((await send(s, 'GET', '/api/info', { session })).status).toBe(200);
    expect((await send(s, 'GET', '/api/info', { session })).status).toBe(200);
    expect((await send(s, 'GET', '/api/info', { session })).status).toBe(200);
    expect((await send(s, 'GET', '/api/info', { session })).status).toBe(429);
    // A bad Host is still 403: the guard runs before the limiter.
    expect((await send(s, 'GET', '/api/info', { headers: { Host: 'evil.test' } })).status).toBe(403);
  });

  it('serves the not-built page and the API when assets are missing', async () => {
    const { s } = await boot(fakeBackend());
    const r = await send(s, 'GET', '/');
    expect(r.status).toBe(200);
    expect(r.text).toContain('UI not built');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect((await send(s, 'GET', '/other')).status).toBe(404);
    expect((await send(s, 'POST', '/')).status).toBe(405);
  });

  it('logs only method, route template, status and duration', async () => {
    const fake = fakeBackend();
    const { s, session, logs } = await boot(fake);
    await send(s, 'POST', '/api/invitations', { session, body: { label: 'SECRETLABEL' } });
    await send(s, 'GET', '/api/servers/my-alias/tools?token=QUERYSECRET', { session });
    await send(s, 'GET', '/api/info', { headers: { Authorization: 'Bearer WRONGBEARER' } });
    await send(s, 'GET', '/api/unknown/PATHSECRET', { session });
    await send(s, 'GET', '/static/PATHSECRET2');
    const text = logs.join('\n');
    for (const bad of [s.secret, session, TOKEN_TEXT, 'SECRETLABEL', 'QUERYSECRET', 'WRONGBEARER', 'PATHSECRET', 'my-alias', 'Bearer']) {
      expect(text).not.toContain(bad);
    }
    expect(logs.every((l) => /^[A-Z]+ \S+ \d{3} \d+ms$/.test(l))).toBe(true);
    expect(logs).toContainEqual(expect.stringMatching(/^GET \/api\/servers\/:alias\/tools 200 /));
    expect(logs).toContainEqual(expect.stringMatching(/^POST \/api\/invitations 201 /));
    expect(logs).toContainEqual(expect.stringMatching(/^GET \/api\/info 401 /));
  });
});

/** Opens /api/live and returns a reader over the raw text plus a close function. */
function openStream(s: ConsoleServer, session: string): Promise<{ status: number; text: () => string; close: () => void }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: s.port,
        path: '/api/live',
        headers: { Host: `127.0.0.1:${s.port}`, Authorization: `Bearer ${session}` },
      },
      (res) => {
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (buf += c));
        res.on('error', () => undefined);
        resolve({ status: res.statusCode ?? 0, text: () => buf, close: () => req.destroy() });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(cond()).toBe(true);
}

describe('live relay', () => {
  it('relays five fields only, sends heartbeats, and unsubscribes on close', async () => {
    const fake = fakeBackend();
    const { s, session } = await boot(fake, { heartbeatMs: 20 });
    const stream = await openStream(s, session);
    expect(stream.status).toBe(200);
    await until(() => fake.listeners() === 1);
    fake.emit({
      kind: 'call.denied',
      ts: '2026-01-01T00:00:00.000Z',
      alias: 'a',
      tool: 't',
      reason: 'tool_unmapped',
      token: TOKEN_TEXT,
      args: { path: '/hr/x' },
    });
    await until(() => stream.text().includes('event: live'));
    await until(() => stream.text().includes(': keep-alive'));
    const data = /data: (.*)\n/.exec(stream.text())?.[1] as string;
    expect(JSON.parse(data)).toEqual({
      kind: 'call.denied',
      ts: '2026-01-01T00:00:00.000Z',
      alias: 'a',
      tool: 't',
      reason: 'tool_unmapped',
    });
    expect(stream.text()).not.toContain(TOKEN_TEXT);
    stream.close();
    await until(() => fake.listeners() === 0);
  });

  it('allows four streams and refuses the fifth until one closes', async () => {
    const fake = fakeBackend();
    const { s, session } = await boot(fake);
    const open = [];
    for (let i = 0; i < 4; i++) open.push(await openStream(s, session));
    await until(() => fake.listeners() === 4);
    const fifth = await send(s, 'GET', '/api/live', { session });
    expect([fifth.status, fifth.text]).toEqual([429, '{"error":"too_many_streams"}']);
    open[0]?.close();
    await until(() => fake.listeners() === 3);
    const again = await openStream(s, session);
    expect(again.status).toBe(200);
    again.close();
    open.forEach((o) => o.close());
  });

  it('requires a session for the stream', async () => {
    const { s } = await boot(fakeBackend());
    expect((await send(s, 'GET', '/api/live')).status).toBe(401);
  });
});

describe('dashboard consoleApi client against the real server', () => {
  it('drives bootstrap and the calls the UI makes', async () => {
    const fake = fakeBackend();
    const logs: string[] = [];
    const s = await startConsoleServer({
      backend: fake.backend,
      assetsDir: fileURLToPath(new URL('./does-not-exist/', import.meta.url)),
      log: (l) => logs.push(l),
    });
    server = s;
    const modPath = fileURLToPath(new URL('../../../../apps/dashboard/src/console/consoleApi.ts', import.meta.url));
    const mod = (await import(/* @vite-ignore */ modPath)) as {
      bootstrapSession(env: unknown): Promise<{ session: string | null }>;
      createConsoleApi(o: { session: string; fetch?: typeof fetch; onUnauthorized?: () => void }): Record<string, (...a: never[]) => Promise<unknown>>;
      ConsoleApiError: new (...a: never[]) => Error & { status: number; code: string };
    };
    const origin = `http://127.0.0.1:${s.port}`;
    // The client uses relative paths; resolve them against the server and send Host as the browser would.
    const f: typeof fetch = (input, init) => fetch(new URL(String(input), origin), init);
    const store = new Map<string, string>();
    const replaced: string[] = [];
    const boot1 = await mod.bootstrapSession({
      fetch: f,
      storage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
      location: { hash: `#secret=${s.secret}`, pathname: '/', search: '' },
      history: { replaceState: (_d: unknown, _u: string, url?: string | URL | null) => void replaced.push(String(url)) },
    });
    expect(boot1.session).toEqual(expect.any(String));
    expect(replaced).toEqual(['/']);
    const session = boot1.session as string;

    let unauthorized = 0;
    const api = mod.createConsoleApi({ session, fetch: f, onUnauthorized: () => void unauthorized++ }) as unknown as {
      info(): Promise<unknown>;
      listServers(): Promise<unknown>;
      refreshServer(a: string): Promise<unknown>;
      addHttpServer(i: unknown): Promise<unknown>;
      removeServer(a: string): Promise<void>;
      proposeStdioServer(i: unknown): Promise<unknown>;
      confirmStdioServer(p: string, c: string): Promise<unknown>;
      listTools(a: string): Promise<unknown>;
      approveIdentity(a: string, id: string): Promise<void>;
      approveTool(a: string, t: string, f: string): Promise<unknown>;
      listInvitations(): Promise<unknown>;
      createInvitation(i: unknown): Promise<{ token: string }>;
      narrowInvitation(i: unknown): Promise<{ token: string }>;
      revokeInvitation(id: string): Promise<unknown>;
      connectEntries(): Promise<unknown>;
      usage(): Promise<unknown>;
    };
    expect(await api.info()).toEqual({ id: 'local' });
    await api.listServers();
    await api.refreshServer('a b');
    await api.addHttpServer({ alias: 'a', url: 'http://127.0.0.1:1/' });
    await expect(api.removeServer('a b')).resolves.toBeUndefined();
    await api.proposeStdioServer({ alias: 'a', command: 'x' });
    await api.confirmStdioServer('p', 'x y');
    await api.listTools('a');
    await expect(api.approveIdentity('a', 'id1')).resolves.toBeUndefined();
    await api.approveTool('a', 'weird/tool', 'fp');
    await api.listInvitations();
    expect((await api.createInvitation({ label: 'l' })).token).toBe(TOKEN_TEXT);
    expect((await api.narrowInvitation({ parentId: 'p1', label: 'l' })).token).toBe(TOKEN_TEXT);
    await api.revokeInvitation('p1');
    await api.connectEntries();
    await api.usage();
    expect(fake.calls.map((c) => c[0])).toEqual([
      'info', 'listServers', 'refreshServer', 'addHttpServer', 'removeServer', 'proposeStdioServer',
      'confirmStdioServer', 'listTools', 'approveIdentity', 'approveTool', 'listInvitations',
      'createInvitation', 'narrowInvitation', 'revokeInvitation', 'connectEntries', 'usage',
    ]);
    expect(fake.calls.find((c) => c[0] === 'refreshServer')?.[1]).toEqual(['a b']);
    expect(fake.calls.find((c) => c[0] === 'approveTool')?.[1]).toEqual(['a', 'weird/tool', 'fp']);
    expect(fake.calls.find((c) => c[0] === 'confirmStdioServer')?.[1]).toEqual(['p', 'x y']);
    expect(fake.calls.find((c) => c[0] === 'narrowInvitation')?.[1][0]).toMatchObject({ parentId: 'p1' });

    fake.calls.length = 0;
    const rapi = api as unknown as {
      listResourceMappings(a: string): Promise<unknown>;
      setResourceMapping(a: string, t: string, arg: string): Promise<unknown>;
      removeResourceMapping(a: string, t: string): Promise<void>;
    };
    await rapi.listResourceMappings('a');
    await rapi.setResourceMapping('a', 'wei/rd', 'path');
    await expect(rapi.removeResourceMapping('a', 'wei/rd')).resolves.toBeUndefined();
    expect(fake.calls).toEqual([
      ['listResourceMappings', ['a']],
      ['setResourceMapping', ['a', 'wei/rd', 'path']],
      ['removeResourceMapping', ['a', 'wei/rd']],
    ]);

    // Error shape the client reads, and the 401 callback.
    fake.failWith = new ConsoleError('changed_since_viewed');
    await expect(api.approveTool('a', 't', 'f')).rejects.toMatchObject({ status: 409, code: 'changed_since_viewed' });
    fake.failWith = undefined;
    const bad = mod.createConsoleApi({ session: 'nope', fetch: f, onUnauthorized: () => void unauthorized++ });
    await expect(bad['listServers']?.()).rejects.toMatchObject({ status: 401 });
    expect(unauthorized).toBe(1);

    expect(logs.join('\n')).not.toContain(session);
  });
});
