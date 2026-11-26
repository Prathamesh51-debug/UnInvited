// Feature: local-console, Property 2: Host and Origin filter
// Validates: Requirements 3.1, 3.2, 3.3
//
// Accepted set (bound port P), nothing else:
//   Host:   `127.0.0.1:P`, `localhost:P`, `[::1]:P`, compared ASCII case-insensitively.
//   Origin: absent, or `http://` followed by one of those three Hosts (scheme and host case-insensitive).
// Everything else gets 403 and no backend call, with or without a valid session: other IPv4 encodings
// (decimal, octal, hex, short), IPv6 forms (expanded, IPv4-mapped, unbracketed), trailing dots, userinfo,
// wrong or missing ports, rebinding-style names, `https`, `null`, other schemes and ports, malformed text.
// An accepted Host with an absent or accepted Origin is passed on (401 without a session, 200 with one).
import { request } from 'node:http';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConsoleBackend } from '../../src/console/backend.js';
import { checkHostAndOrigin, isAcceptedHost } from '../../src/console/guard.js';
import { startConsoleServer } from '../../src/console/server.js';
import type { ConsoleServer } from '../../src/console/server.js';

const NAMES = ['127.0.0.1', 'localhost', '[::1]'] as const;
const TIMEOUT = 120_000;

let server: ConsoleServer;
let session: string;
let calls = 0;

beforeAll(async () => {
  const backend = {
    info: async () => {
      calls++;
      return { id: 'local' };
    },
  } as unknown as ConsoleBackend;
  server = await startConsoleServer({
    backend,
    assetsDir: fileURLToPath(new URL('./does-not-exist/', import.meta.url)),
    log: () => undefined,
    rateLimit: { max: 1_000_000, windowMs: 60_000 },
  });
  const ex = server.sessions.exchange(server.secret);
  if (ex.status !== 'ok') throw new Error('session exchange failed');
  session = ex.session;
});

afterAll(async () => {
  await server?.close();
});

function accepted(port: number): Set<string> {
  return new Set(NAMES.map((n) => `${n}:${port}`));
}

function isInSet(value: string, port: number): boolean {
  return accepted(port).has(value.toLowerCase());
}

/** Flip the case of letters by a bit mask: deterministic, so shrinking works. */
function mixCase(s: string, bits: number): string {
  return [...s].map((c, i) => (((bits >>> i % 30) & 1) === 1 ? c.toUpperCase() : c.toLowerCase())).join('');
}

const mask = fc.integer({ min: 0, max: 0x3fffffff });
const headerChar = fc.integer({ min: 0x21, max: 0x7e }).map((n) => String.fromCharCode(n));
const headerText = fc.array(headerChar, { minLength: 0, maxLength: 40 }).map((a) => a.join(''));
const evilName = fc.constantFrom('evil.example', 'attacker.test', 'a.b.c.example', 'LocalHost.Evil.Example');

/** Hosts that are not in the accepted set, in many encodings. */
function badHost(port: number): fc.Arbitrary<string> {
  const otherPort = fc
    .oneof(
      fc.integer({ min: 0, max: 65535 }),
      fc.constantFrom(port + 1, port - 1, port + 65536, 0, 65535, 80, 443, 8080),
    )
    .filter((p) => p !== port);
  const encodings = [
    '2130706433', '0x7f000001', '0X7F.0.0.1', '0177.0.0.1', '0177.0.0.01', '0x7f.0.0.1', '127.1', '127.0.1',
    '127.000.000.001', '017700000001', '127.0.0.2', '127.255.255.254', '0.0.0.0', '10.0.0.1', '192.168.1.1',
    '169.254.169.254', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[::FFFF:7F00:0001]', '[0:0:0:0:0:0:0:1]',
    '[0000:0000:0000:0000:0000:0000:0000:0001]', '[::0001]', '[::]', '[::2]', '[fe80::1]', '[::1%25lo]', '[::1].',
    '::1', '[::1', '::1]', '127.0.0.1.', 'localhost.', 'localhost..', '.localhost', '.127.0.0.1', 'LOCALHOST.',
    '127.0.0.1.evil.example', 'localhost.evil.example', '127.0.0.1-evil.example', 'xlocalhost', 'localhostx',
    'local%68ost', '127.0.0.1%00', '%31%32%37.0.0.1', '[::1]x', '', ' ',
  ];
  const fromEncoding = fc.tuple(fc.constantFrom(...encodings), fc.constantFrom('', ':P', ':Q', ':0'), otherPort, mask).map(
    ([h, suffix, q, bits]) =>
      mixCase(h + (suffix === ':P' ? `:${port}` : suffix === ':Q' ? `:${q}` : suffix), bits),
  );
  const wrongPort = fc.tuple(fc.constantFrom(...NAMES), otherPort, mask).map(([n, p, bits]) => mixCase(`${n}:${p}`, bits));
  const noPort = fc.tuple(fc.constantFrom(...NAMES), mask).map(([n, bits]) => mixCase(n, bits));
  const portForms = fc
    .tuple(
      fc.constantFrom(...NAMES),
      fc.constantFrom(`:0${port}`, `:00${port}`, `:+${port}`, `:${port}.`, `:${port}:${port}`, `:${port}x`, ':', `: ${port}`, `:0x${port.toString(16)}`),
    )
    .map(([n, p]) => n + p);
  const userinfo = fc
    .tuple(fc.constantFrom(...NAMES), evilName, fc.constantFrom('user', 'a:b', '', 'x%40y'))
    .chain(([n, evil, u]) =>
      fc.constantFrom(
        `${u}@${n}:${port}`,
        `${n}:${port}@${evil}`,
        `${n}:${port}@${evil}:${port}`,
        `${evil}@${n}:${port}`,
        `${n}@${evil}:${port}`,
        `${evil}:${port}#@${n}:${port}`,
      ),
    );
  const rebinding = fc
    .tuple(fc.constantFrom(...NAMES.filter((n) => n !== '[::1]')), evilName, mask)
    .chain(([n, evil, bits]) =>
      fc.constantFrom(
        mixCase(`${n}.${evil}:${port}`, bits),
        mixCase(`${evil}.${n}:${port}`, bits),
        mixCase(`${n}:${port}.${evil}`, bits),
        mixCase(`${evil}:${port}`, bits),
        mixCase(`${n}${evil}:${port}`, bits),
      ),
    );
  const dotted = fc.tuple(fc.constantFrom(...NAMES), mask, fc.constantFrom('.', '..', '. ')).map(([n, bits, d]) =>
    mixCase(n.endsWith(']') ? `${n}${d}:${port}` : `${n}${d}:${port}`, bits),
  );
  const noise = headerText;
  return fc
    .oneof(fromEncoding, wrongPort, noPort, portForms, userinfo, rebinding, dotted, noise)
    .filter((h) => !isInSet(h, port));
}

/** Origins that are not `http://` plus an accepted Host. */
function badOrigin(port: number): fc.Arbitrary<string> {
  const goodHost = fc.constantFrom(...NAMES).map((n) => `${n}:${port}`);
  const foreign = fc.tuple(fc.constantFrom('https', 'ftp', 'file', 'ws', 'wss', 'chrome-extension', 'javascript', 'data', 'http+evil'), goodHost).map(
    ([scheme, h]) => `${scheme}://${h}`,
  );
  const otherPort = fc
    .tuple(fc.constantFrom(...NAMES), fc.integer({ min: 0, max: 65535 }).filter((p) => p !== port))
    .map(([n, p]) => `http://${n}:${p}`);
  const fixed = fc.constantFrom(
    'null', 'NULL', '*', '', 'http://', 'http:///', 'http://null', 'http:127.0.0.1', 'http:/127.0.0.1', 'http//127.0.0.1',
    'http://evil.example', 'https://evil.example', 'http://127.0.0.1', 'http://localhost', 'http://[::1]',
    'http://2130706433', 'http://0x7f.0.0.1', 'http://[::ffff:127.0.0.1]', 'http://localhost.', 'http://127.0.0.1.',
    'http://127.0.0.1.evil.example', 'http://localhost.evil.example',
  );
  const tail = fc.tuple(goodHost, fc.constantFrom('/', '/path', '?q=1', '#f', '.', ' x', ',http://evil.example', '@evil.example')).map(
    ([h, t]) => `http://${h}${t}`,
  );
  const userinfo = fc.tuple(goodHost, evilName).chain(([h, evil]) =>
    fc.constantFrom(`http://user@${h}`, `http://${h}@${evil}`, `http://${evil}@${h}`, `http://${evil}:${port}@${h}`),
  );
  const rebind = fc.tuple(fc.constantFrom('127.0.0.1', 'localhost'), evilName).map(([n, e]) => `http://${n}.${e}:${port}`);
  const spaced = goodHost.map((h) => ` http://${h}`);
  return fc.oneof(foreign, otherPort, fixed, tail, userinfo, rebind, spaced, headerText).filter((o) => {
    const l = o.toLowerCase();
    return !(l.startsWith('http://') && isInSet(l.slice('http://'.length), port));
  });
}

function goodHost(port: number): fc.Arbitrary<string> {
  return fc.tuple(fc.constantFrom(...NAMES), mask).map(([n, bits]) => mixCase(`${n}:${port}`, bits));
}

function goodOrigin(port: number): fc.Arbitrary<string | undefined> {
  return fc.option(
    fc.tuple(fc.constantFrom(...NAMES), mask).map(([n, bits]) => mixCase(`http://${n}:${port}`, bits)),
    { nil: undefined },
  );
}

function send(host: string, origin: string | undefined, withSession: boolean): Promise<number> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { Host: host };
    if (origin !== undefined) headers['Origin'] = origin;
    if (withSession) headers['Authorization'] = `Bearer ${session}`;
    const req = request({ host: '127.0.0.1', port: server.port, method: 'GET', path: '/api/info', headers, agent: false }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    });
    req.setTimeout(10_000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

describe('Property 2: Host and Origin filter', () => {
  it('Property 2: pure guard rejects every Host outside the accepted set', () => {
    const port = 54321;
    fc.assert(
      fc.property(fc.oneof(badHost(port), fc.string({ maxLength: 60 }).filter((s) => !isInSet(s, port))), (h) => {
        expect(isAcceptedHost(h, port)).toBe(false);
        expect(checkHostAndOrigin({ host: h }, port)).toEqual({ ok: false, reason: 'host' });
      }),
    );
  }, TIMEOUT);

  it('Property 2: pure guard rejects every foreign Origin, even with an accepted Host', () => {
    const port = 54321;
    fc.assert(
      fc.property(
        goodHost(port),
        fc.oneof(badOrigin(port), fc.string({ maxLength: 60 }).filter((o) => !(o.toLowerCase().startsWith('http://') && isInSet(o.toLowerCase().slice(7), port)))),
        (h, o) => {
          expect(checkHostAndOrigin({ host: h, origin: o }, port)).toEqual({ ok: false, reason: 'origin' });
        },
      ),
    );
  }, TIMEOUT);

  it('Property 2: pure guard refuses absent or repeated Host and repeated Origin headers', () => {
    expect(checkHostAndOrigin({}, 54321)).toEqual({ ok: false, reason: 'host' });
    expect(checkHostAndOrigin({ host: ['127.0.0.1:54321'] }, 54321)).toEqual({ ok: false, reason: 'host' });
    expect(checkHostAndOrigin({ host: '127.0.0.1:54321', origin: ['http://127.0.0.1:54321'] }, 54321)).toEqual({
      ok: false,
      reason: 'origin',
    });
  }, TIMEOUT);

  it('Property 2: pure guard passes exactly the accepted Hosts with an absent or accepted Origin', () => {
    const port = 54321;
    fc.assert(
      fc.property(goodHost(port), goodOrigin(port), (h, o) => {
        expect(checkHostAndOrigin({ host: h, ...(o === undefined ? {} : { origin: o }) }, port)).toEqual({ ok: true });
      }),
    );
  }, TIMEOUT);

  it('Property 2: server answers 403 and makes no backend call for a bad Host or Origin, with or without a session', async () => {
    const port = server.port;
    // HTTP strips leading and trailing whitespace from header values, so padded text is unobservable on the
    // wire (the pure tests above still cover it); the server-level generators send only trimmed values.
    const wireHost = badHost(port).filter((h) => h === h.trim() && h !== ''); // the Node client replaces an empty Host with its own
    const wireOrigin = badOrigin(port).filter((o) => o === o.trim() && o !== '');
    const pair = fc.oneof(
      fc.tuple(wireHost, fc.option(wireOrigin, { nil: undefined })),
      fc.tuple(wireHost, fc.option(fc.constant(`http://127.0.0.1:${port}`), { nil: undefined })),
      fc.tuple(goodHost(port), wireOrigin.map((o): string | undefined => o)),
    );
    await fc.assert(
      fc.asyncProperty(pair, fc.boolean(), async ([host, origin], withSession) => {
        const before = calls;
        const status = await send(host, origin, withSession);
        expect(status).toBe(403);
        expect(calls).toBe(before);
      }),
    );
  }, TIMEOUT);

  it('Property 2: server passes an accepted Host with an absent or accepted Origin on to the session check and route', async () => {
    const port = server.port;
    await fc.assert(
      fc.asyncProperty(goodHost(port), goodOrigin(port), fc.boolean(), async (host, origin, withSession) => {
        const before = calls;
        const status = await send(host, origin, withSession);
        expect(status).toBe(withSession ? 200 : 401);
        expect(calls).toBe(before + (withSession ? 1 : 0));
      }),
    );
  }, TIMEOUT);
});
