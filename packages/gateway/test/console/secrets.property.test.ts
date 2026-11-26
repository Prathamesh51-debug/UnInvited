import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createLocalBackend } from '../../src/console/index.js';
import { startConsoleServer } from '../../src/console/server.js';
import type { ConsoleServer } from '../../src/console/server.js';
import type { UpstreamConnector } from '../../src/upstream.js';

// Feature: local-console, Property 5: No secret in output

// Values that must never appear in any output. Canaries stand in for credentials a request carries.
const BODY_CANARY = 'BODYCANARY7f3a91c2';
const PATH_CANARY = 'PATHCANARY5be0d417';
const URL_CANARY = 'URLCANARY0c88e2a9';
const HEADER_CANARY = 'HDRCANARY91d4b6e3';
const ERROR_CANARY = 'ERRCANARY2a6f0b58';
const WRONG_SECRET_CANARY = 'WRONGSECRETCANARY44d1';
const EVENT_CANARY = 'EVENTCANARY6e19c07d';

interface Entry {
  label: string;
  text: string;
  /** Names of forbidden values this entry may legitimately hold (its own creation token, the session). */
  exempt: Set<string>;
}

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
}

function raw(
  port: number,
  method: string,
  p: string,
  opts: { headers?: Record<string, string>; body?: string; readMs?: number } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { Host: `127.0.0.1:${port}`, ...opts.headers };
    if (opts.body !== undefined) headers['Content-Length'] = String(Buffer.byteLength(opts.body));
    const req = request({ host: '127.0.0.1', port, method, path: p, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') });
      };
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', done);
      res.on('close', done);
      res.on('error', done);
      if (opts.readMs !== undefined) {
        setTimeout(() => {
          done();
          req.destroy();
        }, opts.readMs).unref();
      }
    });
    req.on('error', (e) => {
      // A destroyed stream request is expected; anything else is a real failure.
      if ((e as NodeJS.ErrnoException).code === 'ECONNRESET') return;
      reject(e);
    });
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

let dir: string;
let keyDir: string;
let server: ConsoleServer;
let session: string;
const forbidden = new Map<string, string>();
const everything: Entry[] = [];
let stderrChunks: string[] = [];
let accessLog: string[] = [];
let eventsTokenCount = 0;
let tokenCount = 0;

const connector: UpstreamConnector = async () => {
  throw new Error(`upstream said ${ERROR_CANARY}`);
};

// A live gateway stand-in: GET /events streams events that carry extra fields the relay must drop.
// Port 10 answers 401 so the `unauthorized` path runs too.
const stubFetch = (async (input: URL | string, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input.href);
  const auth = new Headers(init?.headers).get('authorization') ?? '';
  const token = auth.replace(/^Bearer /, '');
  if (token !== '') forbidden.set(`events-invitation#${eventsTokenCount++}`, token);
  if (url.port === '10') return new Response(null, { status: 401 });
  let timer: NodeJS.Timeout | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder();
      timer = setInterval(() => {
        const ev = { kind: 'call', ts: new Date().toISOString(), alias: 'a', tool: 't', reason: 'allowed', token: EVENT_CANARY, args: { x: EVENT_CANARY } };
        try {
          controller.enqueue(enc.encode(`data: ${JSON.stringify(ev)}\n\n`));
        } catch {
          // closed
        }
      }, 15);
      timer.unref();
      init?.signal?.addEventListener('abort', () => {
        clearInterval(timer);
        try {
          controller.close();
        } catch {
          // already closed
        }
      });
    },
    cancel() {
      clearInterval(timer);
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}) as typeof fetch;

function addKeyForms(text: string): void {
  const trimmed = text.trim();
  const hex = trimmed.slice(trimmed.lastIndexOf('/') + 1);
  expect(hex).toMatch(/^[0-9a-f]{32,}$/);
  const bytes = Buffer.from(hex, 'hex');
  forbidden.set('root key (file text)', trimmed);
  forbidden.set('root key (hex)', hex);
  forbidden.set('root key (upper hex)', hex.toUpperCase());
  forbidden.set('root key (base64)', bytes.toString('base64'));
  forbidden.set('root key (base64url)', bytes.toString('base64url'));
  forbidden.set('root key (base64 of file text)', Buffer.from(trimmed).toString('base64'));
}

beforeAll(async () => {
  delete process.env['NODE_ENV'];
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-secrets-'));
  keyDir = path.join(dir, 'keys');
  const configPath = path.join(dir, 'uninvited.config.json');
  await writeFile(
    configPath,
    JSON.stringify({ version: 1, servers: [{ alias: 'seed', transport: 'http', url: 'http://127.0.0.1:9/mcp' }] }),
    'utf8',
  );
  const backend = await createLocalBackend({
    configPath,
    keyDir,
    connector,
    fetch: stubFetch,
    backoffMs: () => 20,
    httpUrl: 'http://127.0.0.1:8787/mcp',
  });
  await backend.info(); // creates the root key
  addKeyForms(await readFile(path.join(keyDir, 'root.key'), 'utf8'));

  server = await startConsoleServer({
    backend,
    assetsDir: path.join(dir, 'no-assets'),
    rateLimit: { max: 1_000_000, windowMs: 60_000 },
    heartbeatMs: 20,
    log: (line) => {
      accessLog.push(line);
      process.stderr.write(line + '\n');
    },
  });
  forbidden.set('console secret', server.secret);
  const ex = await raw(server.port, 'POST', '/api/session', {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ secret: server.secret }),
  });
  expect(ex.status).toBe(200);
  session = (JSON.parse(ex.text) as { session: string }).session;
  forbidden.set('console session', session);
  forbidden.set('url userinfo', URL_CANARY);
  forbidden.set('literal header value', HEADER_CANARY);
  forbidden.set('request body canary', BODY_CANARY);
  forbidden.set('request path canary', PATH_CANARY);
  forbidden.set('upstream error text', ERROR_CANARY);
  forbidden.set('wrong secret canary', WRONG_SECRET_CANARY);
  forbidden.set('relayed event extra field', EVENT_CANARY);
});

afterAll(async () => {
  await server?.close();
  await rm(dir, { recursive: true, force: true });
});

interface Run {
  entries: Entry[];
  ids: string[];
  tokens: Map<string, string>;
}

const JSON_H = { 'Content-Type': 'application/json' };

async function call(
  run: Run,
  label: string,
  method: string,
  p: string,
  o: { body?: unknown; auth?: string | null; headers?: Record<string, string>; rawBody?: string; readMs?: number } = {},
): Promise<Reply> {
  const headers: Record<string, string> = { ...(o.body !== undefined || o.rawBody !== undefined ? JSON_H : {}), ...o.headers };
  const auth = o.auth === undefined ? session : o.auth;
  if (auth !== null) headers['Authorization'] = `Bearer ${auth}`;
  const body = o.rawBody ?? (o.body === undefined ? undefined : JSON.stringify(o.body));
  const reply = await raw(server.port, method, p, { headers, ...(body === undefined ? {} : { body }), ...(o.readMs === undefined ? {} : { readMs: o.readMs }) });
  const entry: Entry = {
    label,
    text: `${reply.status}\n${JSON.stringify(reply.headers)}\n${reply.text}`,
    exempt: new Set(),
  };
  run.entries.push(entry);
  return reply;
}

function registerToken(run: Run, entry: Entry, id: string, token: string): void {
  const n = tokenCount++;
  forbidden.set(`invitation token#${n}`, token);
  forbidden.set(`invitation token tail#${n}`, token.slice(-40));
  entry.exempt.add(`invitation token#${n}`);
  entry.exempt.add(`invitation token tail#${n}`);
  run.ids.push(id);
  run.tokens.set(id, token);
}

type Op =
  | { t: 'create'; tools: string[]; expires: string; maxCalls?: number; once?: boolean; session?: string; keep: boolean }
  | { t: 'narrow'; pick: number; unknown: boolean; withToken: boolean; garbage: boolean }
  | { t: 'revoke'; pick: number; unknown: boolean }
  | { t: 'addServer'; alias: string; url: number; headers: number }
  | { t: 'removeServer'; alias: string }
  | { t: 'serverRead'; kind: 'list' | 'tools' | 'refresh' | 'resources'; alias: string }
  | { t: 'setMapping'; alias: string; tool: string; arg: string }
  | { t: 'read'; path: '/api/info' | '/api/invitations' | '/api/usage' | '/api/connect' | '/api/audit' | '/api/live/source' }
  | { t: 'live'; action: 'configure' | 'configureDenied' | 'configureBadSession' | 'disconnect' | 'stream'; session?: string }
  | { t: 'bad'; kind: 'noAuth' | 'badBearer' | 'badHost' | 'badOrigin' | 'wrongType' | 'oversize' | 'unknownPath' | 'wrongSecret' | 'badJson' };

const alias = fc.stringMatching(/^[a-z]{1,6}$/);
const toolName = fc.constantFrom('crypt__read_file', 'crypt__list_files', 'mail__send', 'x__y');
const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ t: fc.constant('create' as const), tools: fc.array(toolName, { maxLength: 3 }), expires: fc.constantFrom('1h', '30m', '1d', 'bogus', ''), maxCalls: fc.option(fc.integer({ min: -2, max: 50 }), { nil: undefined }), once: fc.option(fc.boolean(), { nil: undefined }), session: fc.option(fc.stringMatching(/^[A-Za-z0-9]{1,12}$/), { nil: undefined }), keep: fc.boolean() }, { requiredKeys: ['t', 'tools', 'expires', 'keep'] }) },
  { weight: 3, arbitrary: fc.record({ t: fc.constant('narrow' as const), pick: fc.nat(10), unknown: fc.boolean(), withToken: fc.boolean(), garbage: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('revoke' as const), pick: fc.nat(10), unknown: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('addServer' as const), alias, url: fc.nat(3), headers: fc.nat(3) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('removeServer' as const), alias }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('serverRead' as const), kind: fc.constantFrom('list', 'tools', 'refresh', 'resources'), alias: fc.oneof(fc.constant('seed'), alias) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('setMapping' as const), alias: fc.oneof(fc.constant('seed'), alias), tool: fc.constantFrom('read_file', 'x'), arg: fc.constantFrom('path', 'bad arg', '') }) },
  { weight: 3, arbitrary: fc.record({ t: fc.constant('read' as const), path: fc.constantFrom('/api/info', '/api/invitations', '/api/usage', '/api/connect', '/api/audit', '/api/live/source') }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('live' as const), action: fc.constantFrom('configure', 'configureDenied', 'configureBadSession', 'disconnect', 'stream'), session: fc.option(fc.stringMatching(/^[A-Za-z0-9]{1,12}$/), { nil: undefined }) }, { requiredKeys: ['t', 'action'] }) },
  { weight: 3, arbitrary: fc.record({ t: fc.constant('bad' as const), kind: fc.constantFrom('noAuth', 'badBearer', 'badHost', 'badOrigin', 'wrongType', 'oversize', 'unknownPath', 'wrongSecret', 'badJson') }) },
) as fc.Arbitrary<Op>;

const URLS = ['http://127.0.0.1:9100/mcp', `https://user:${URL_CANARY}@example.com/x`, 'not a url', 'ftp://example.com/'];
const HEADERS: Array<Record<string, string> | undefined> = [
  undefined,
  { Authorization: 'env:UNINVITED_SECRETS_TEST' },
  { Authorization: `Bearer ${HEADER_CANARY}` },
  { 'X-Key': HEADER_CANARY },
];

async function exec(run: Run, op: Op): Promise<void> {
  const pickId = (pick: number, unknown: boolean): string =>
    unknown || run.ids.length === 0 ? 'f'.repeat(32) : (run.ids[pick % run.ids.length] as string);
  switch (op.t) {
    case 'create': {
      const body = {
        label: `inv ${run.ids.length}`,
        tools: op.tools,
        prefixes: ['/case/42/'],
        expires: op.expires,
        ...(op.maxCalls === undefined ? {} : { maxCalls: op.maxCalls }),
        ...(op.once === undefined ? {} : { once: op.once }),
        ...(op.session === undefined ? {} : { session: op.session }),
        keepToken: op.keep,
        junk: BODY_CANARY,
      };
      const r = await call(run, 'POST /api/invitations', 'POST', '/api/invitations', { body });
      if (r.status === 201) {
        const parsed = JSON.parse(r.text) as { view: { id: string }; token: string };
        registerToken(run, run.entries[run.entries.length - 1] as Entry, parsed.view.id, parsed.token);
      }
      return;
    }
    case 'narrow': {
      const id = pickId(op.pick, op.unknown);
      const parentToken = run.tokens.get(id);
      const token = op.garbage ? `garbage.${BODY_CANARY}` : op.withToken ? parentToken : undefined;
      const body = { label: 'child', tools: ['crypt__read_file'], prefixes: ['/case/42/notes/'], ...(token === undefined ? {} : { token }), junk: BODY_CANARY };
      const r = await call(run, 'POST /api/invitations/:id/narrow', 'POST', `/api/invitations/${id}/narrow`, { body });
      if (r.status === 201) {
        const parsed = JSON.parse(r.text) as { view: { id: string }; token: string };
        registerToken(run, run.entries[run.entries.length - 1] as Entry, parsed.view.id, parsed.token);
      }
      return;
    }
    case 'revoke':
      await call(run, 'POST /api/invitations/:id/revoke', 'POST', `/api/invitations/${pickId(op.pick, op.unknown)}/revoke`, { body: {} });
      return;
    case 'addServer': {
      const headers = HEADERS[op.headers];
      await call(run, 'POST /api/servers', 'POST', '/api/servers', {
        body: { alias: op.alias, url: URLS[op.url], ...(headers === undefined ? {} : { headers }), junk: BODY_CANARY },
      });
      return;
    }
    case 'removeServer':
      await call(run, 'DELETE /api/servers/:alias', 'DELETE', `/api/servers/${op.alias}`);
      return;
    case 'serverRead': {
      if (op.kind === 'list') await call(run, 'GET /api/servers', 'GET', '/api/servers');
      else if (op.kind === 'tools') await call(run, 'GET tools', 'GET', `/api/servers/${op.alias}/tools`);
      else if (op.kind === 'resources') await call(run, 'GET resources', 'GET', `/api/servers/${op.alias}/resources`);
      else await call(run, 'POST refresh', 'POST', `/api/servers/${op.alias}/refresh`, { body: {} });
      return;
    }
    case 'setMapping':
      await call(run, 'PUT resources', 'PUT', `/api/servers/${op.alias}/resources/${op.tool}`, { body: { arg: op.arg, junk: BODY_CANARY } });
      return;
    case 'read':
      await call(run, `GET ${op.path}`, 'GET', op.path);
      return;
    case 'live': {
      if (op.action === 'disconnect') await call(run, 'DELETE /api/live/source', 'DELETE', '/api/live/source');
      else if (op.action === 'stream') await call(run, 'GET /api/live', 'GET', '/api/live', { readMs: 120 });
      else {
        const url = op.action === 'configureDenied' ? 'http://127.0.0.1:10/mcp' : op.action === 'configureBadSession' ? 'ftp://example.com/' : 'http://127.0.0.1:9/mcp';
        await call(run, 'POST /api/live/source', 'POST', '/api/live/source', { body: { url, ...(op.session === undefined ? {} : { session: op.session }), junk: BODY_CANARY } });
      }
      return;
    }
    case 'bad': {
      switch (op.kind) {
        case 'noAuth':
          await call(run, 'no bearer', 'GET', '/api/invitations', { auth: null });
          return;
        case 'badBearer':
          await call(run, 'bad bearer', 'GET', '/api/invitations', { auth: `${session.slice(0, -1)}x` });
          return;
        case 'badHost':
          await call(run, 'bad host', 'GET', '/api/invitations', { headers: { Host: `evil.example:${server.port}` } });
          return;
        case 'badOrigin':
          await call(run, 'bad origin', 'GET', '/api/invitations', { headers: { Origin: 'http://evil.example' } });
          return;
        case 'wrongType':
          await call(run, 'wrong content type', 'POST', '/api/invitations', { rawBody: `{"junk":"${BODY_CANARY}"}`, headers: { 'Content-Type': 'text/plain' } });
          return;
        case 'oversize':
          await call(run, 'oversize body', 'POST', '/api/invitations', { rawBody: JSON.stringify({ junk: `${BODY_CANARY}${'a'.repeat(70 * 1024)}` }) });
          return;
        case 'unknownPath':
          await call(run, 'unknown path', 'GET', `/api/${PATH_CANARY}?q=${PATH_CANARY}`);
          await call(run, 'static path', 'GET', `/${PATH_CANARY}?q=${PATH_CANARY}`);
          return;
        case 'wrongSecret':
          await call(run, 'wrong secret', 'POST', '/api/session', { auth: null, body: { secret: WRONG_SECRET_CANARY } });
          return;
        case 'badJson':
          await call(run, 'bad json', 'POST', '/api/invitations', { rawBody: `{"junk": "${BODY_CANARY}`, });
          return;
      }
    }
  }
}

function findLeak(entries: readonly Entry[]): string | undefined {
  for (const e of entries) {
    for (const [name, value] of forbidden) {
      if (e.exempt.has(name)) continue;
      if (e.text.includes(value)) return `${e.label} contains ${name}`;
    }
  }
  return undefined;
}

describe('console secrets', () => {
  it(
    'Property 5: No secret in output',
    async () => {
      const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
        stderrChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8'));
        return true;
      });
      const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
        stderrChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8'));
        return true;
      });
      try {
        await fc.assert(
          fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 12 }), async (ops) => {
            stderrChunks = [];
            accessLog = [];
            const run: Run = { entries: [], ids: [], tokens: new Map() };
            for (const op of ops) await exec(run, op);
            // Let relayed events and access-log lines settle.
            await new Promise((r) => setTimeout(r, 30));

            const logs: Entry[] = [
              { label: 'access log', text: accessLog.join('\n'), exempt: new Set() },
              { label: 'stderr and stdout', text: stderrChunks.join(''), exempt: new Set() },
            ];
            everything.push(...run.entries, ...logs);
            const leak = findLeak([...run.entries, ...logs]);
            expect(leak, leak).toBeUndefined();

            // Requirement 13.3: an access line is method, route template, status (and a duration).
            for (const line of accessLog) expect(line).toMatch(/^[A-Z]+ \S+ \d{3} \d+ms$/);
            // Requirement 13.1: nothing but a Creation_Response holds invitation text, so a rerun of every
            // listed view shows no token either; covered by the scan above.
          }),
        );
      } finally {
        errSpy.mockRestore();
        outSpy.mockRestore();
      }
      // Values minted late (events invitations are minted asynchronously) are checked against all output.
      // The generator must have reached the token-bearing paths, or the scan proves nothing.
      expect(tokenCount).toBeGreaterThan(0);
      expect(eventsTokenCount).toBeGreaterThan(0);
      const late = findLeak(everything);
      expect(late, late).toBeUndefined();
      await raw(server.port, 'DELETE', '/api/live/source', { headers: { Authorization: `Bearer ${session}` } });
      // The root key file is unchanged and still owner data only; nothing above may have copied it elsewhere.
      expect(await readFile(path.join(keyDir, 'root.key'), 'utf8')).toBe(forbidden.get('root key (file text)') + '\n');
    },
    300_000,
  );
});
