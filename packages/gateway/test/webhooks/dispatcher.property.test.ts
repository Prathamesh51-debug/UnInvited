import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type { ClientRequest, IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { GatewayEvent } from '../../src/events.js';
import { createHostedFetch } from '../../src/hosted/connector.js';
import type { HttpsRequestImpl } from '../../src/hosted/connector.js';
import { classifyAddress } from '../../src/hosted/ssrf.js';
import { createWebhookDispatcher } from '../../src/webhooks/dispatcher.js';
import type { WebhookDefinition } from '../../src/webhooks/types.js';

const TIMEOUT = 60_000;

// ---- address generators -------------------------------------------------------------------

const octet = fc.integer({ min: 0, max: 255 });

/** Reserved IPv4 and IPv6 answers a rebinding resolver may return. */
const reservedIp: fc.Arbitrary<string> = fc.oneof(
  fc.tuple(octet, octet, octet).map(([a, b, c]) => `10.${a}.${b}.${c}`),
  fc.tuple(octet, octet, octet).map(([a, b, c]) => `127.${a}.${b}.${c}`),
  fc.tuple(octet, octet).map(([a, b]) => `169.254.${a}.${b}`),
  fc.tuple(fc.integer({ min: 16, max: 31 }), octet, octet).map(([a, b, c]) => `172.${a}.${b}.${c}`),
  fc.tuple(octet, octet).map(([a, b]) => `192.168.${a}.${b}`),
  fc.tuple(fc.integer({ min: 64, max: 127 }), octet, octet).map(([a, b, c]) => `100.${a}.${b}.${c}`),
  fc.tuple(octet, octet, octet).map(([a, b, c]) => `0.${a}.${b}.${c}`),
  fc.tuple(fc.integer({ min: 224, max: 255 }), octet, octet, octet).map(([a, b, c, d]) => `${a}.${b}.${c}.${d}`),
  fc.tuple(octet, octet).map(([a, b]) => `198.18.${a}.${b}`),
  fc.tuple(octet, octet).map(([a, b]) => `${a}.${b}.0.0`).filter((s) => !classifyAddress(s).allowed),
  fc.tuple(octet, octet, octet, octet).map(([a, b, c, d]) => `::ffff:${a}.${b}.${c}.${d}`).filter((s) => !classifyAddress(s).allowed),
  fc.constantFrom(
    '::1',
    '::',
    'fe80::1',
    'fc00::1',
    'fd12:3456::1',
    'ff02::1',
    '64:ff9b::808:808',
    '2002:7f00:1::1',
    '2001:db8::1',
    '::ffff:7f00:1',
    '::ffff:169.254.169.254',
    '169.254.169.254',
    '100.100.100.200',
  ),
);

/** Public unicast answers the policy accepts. */
const publicIp: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom('8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111', '2001:4860:4860::8888'),
  fc.tuple(fc.integer({ min: 11, max: 99 }), octet, octet, fc.integer({ min: 1, max: 254 })).map(([a, b, c, d]) => `${a}.${b}.${c}.${d}`),
).filter((s) => classifyAddress(s).allowed);

/** Hostnames that pass the URL policy and are resolved by the stub resolver. */
const hostname = fc
  .tuple(fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/), fc.constantFrom('example.test', 'hooks.example', 'svc.example.org'))
  .map(([label, domain]) => `${label}.${domain}`);

// ---- URLs the policy must reject before any resolution ------------------------------------

const hostileUrl: fc.Arbitrary<string> = fc.oneof(
  // IPv4 literals in canonical and non-canonical encodings
  reservedIp.filter((s) => !s.includes(':')).map((ip) => `https://${ip}/hook`),
  fc.constantFrom(
    'https://2130706433/hook', // decimal 127.0.0.1
    'https://0x7f000001/hook',
    'https://0x7f.0.0.1/hook',
    'https://0177.0.0.1/hook',
    'https://017700000001/hook',
    'https://127.1/hook',
    'https://127.0.1/hook',
    'https://127.0.0.1./hook',
    'https://%31%32%37.0.0.1/hook',
    'https://169.254.169.254/latest/meta-data',
    'https://2852039166/hook', // decimal 169.254.169.254
    'https://0xa9fea9fe/hook',
    'https://0/hook',
    'https://localhost/hook',
    'https://LOCALHOST/hook',
    'https://a.localhost/hook',
    'https://printer.local/hook',
    'https://db.internal/hook',
    'https://host.localdomain/hook',
    'https://[::1]/hook',
    'https://[::ffff:127.0.0.1]/hook',
    'https://[::ffff:7f00:1]/hook',
    'https://[fe80::1]/hook',
    'https://[fc00::1]/hook',
    'https://[64:ff9b::7f00:1]/hook',
    'https://[2002:7f00:1::]/hook',
    'https://[0:0:0:0:0:0:0:1]/hook',
    'http://example.test/hook',
    'ftp://example.test/hook',
    'https://user:pass@example.test/hook',
    'https://user@example.test/hook',
    'https://example.test:8080/hook',
    'https://example.test:22/hook',
    '//example.test/hook',
    'example.test/hook',
    'https://exa mple.test/hook',
    'https://example.test/\u0000',
    '',
  ),
  // IPv6 reserved literals in brackets
  reservedIp.filter((s) => s.includes(':')).map((ip) => `https://[${ip}]/hook`),
  // reserved IPv4 literals with a hostile port or userinfo
  reservedIp.filter((s) => !s.includes(':')).map((ip) => `https://u@${ip}:8443/hook`),
);

// ---- request seam -------------------------------------------------------------------------

interface Seen {
  host: string;
  path: string;
  servername: string | undefined;
}

interface Rig {
  fetchImpl: typeof fetch;
  requests: Seen[];
  /** One entry per resolver call: the name and the answers returned. */
  resolutions: Array<{ name: string; answers: readonly string[] }>;
}

type Plan = (name: string, call: number) => readonly string[];

/** Fake https.request: records the connect options, answers with `status`/`location`, opens no socket. */
function makeRig(plan: Plan, status: number, location: string | undefined): Rig {
  const requests: Seen[] = [];
  const resolutions: Rig['resolutions'] = [];
  const calls = new Map<string, number>();
  const requestImpl: HttpsRequestImpl = (options: RequestOptions, callback: (res: IncomingMessage) => void) => {
    requests.push({
      host: String(options.host),
      path: String(options.path),
      servername: options.servername,
    });
    const req = new EventEmitter() as unknown as ClientRequest;
    (req as unknown as { setTimeout: () => void }).setTimeout = () => {};
    (req as unknown as { destroy: () => void }).destroy = () => {};
    (req as unknown as { end: () => void }).end = () => {
      setImmediate(() => {
        const res = Readable.from([]) as unknown as Record<string, unknown>;
        res.statusCode = status;
        res.headers = location === undefined ? {} : { location };
        res.setTimeout = () => res;
        callback(res as unknown as IncomingMessage);
      });
    };
    return req;
  };
  const fetchImpl = createHostedFetch({
    resolver: async (name) => {
      const n = calls.get(name) ?? 0;
      calls.set(name, n + 1);
      const answers = plan(name, n);
      resolutions.push({ name, answers });
      return answers;
    },
    requestImpl,
  });
  return { fetchImpl, requests, resolutions };
}

function webhook(id: string, url: string): WebhookDefinition {
  return {
    id,
    url,
    format: 'generic',
    subscribedTypes: ['call_denied'],
    secretSealed: 'test-secret',
    createdAtMs: 0,
  };
}

const EVENT = { kind: 'call_denied', ts: '2026-01-01T00:00:00.000Z', alias: 'a', tool: 't', reason: 'tool_unmapped' } as unknown as GatewayEvent;

/** Runs deliveries for every definition and waits until each has been delivered or has failed. */
async function run(rig: Rig, defs: WebhookDefinition[], maxAttempts: number) {
  const d = createWebhookDispatcher({
    fetchImpl: rig.fetchImpl,
    sleep: async () => {},
    random: () => 0,
    maxAttempts,
    timeoutMs: 2000,
    disableAfter: 1000,
    rateLimit: { maxDeliveries: 1_000_000, perMs: 60_000 },
  });
  for (const def of defs) d.enqueue(def, EVENT);
  const deadline = Date.now() + 20_000;
  for (;;) {
    const s = d.stats();
    if (s.delivered + s.failed >= defs.length) break;
    if (Date.now() > deadline) throw new Error('dispatcher did not settle');
    await new Promise((r) => setImmediate(r));
  }
  const stats = d.stats();
  await d.close();
  return stats;
}

/** Every request must target an address the classifier allows, from a resolution whose answers were all allowed. */
function assertOnlyVettedTargets(rig: Rig): void {
  const vetted = rig.resolutions.filter((r) => r.answers.length > 0 && r.answers.every((a) => classifyAddress(a).allowed));
  // each delivery attempt resolves once, so requests can never outnumber fully vetted resolutions
  expect(rig.requests.length).toBeLessThanOrEqual(vetted.length);
  const allowedFirst = new Set(vetted.map((r) => r.answers[0]));
  for (const req of rig.requests) {
    expect(classifyAddress(req.host).allowed).toBe(true);
    expect(allowedFirst.has(req.host)).toBe(true);
  }
}

describe('webhook delivery never targets an SSRF-rejected address', () => {
  it('Property 2 sanity: every generated reserved answer is rejected by the classifier', () => {
    fc.assert(
      fc.property(reservedIp, (ip) => {
        expect(classifyAddress(ip).allowed).toBe(false);
      }),
    );
  }, TIMEOUT);

  // Feature: change-watch, Property 2: Webhook delivery never targets an SSRF-rejected address
  it('Property 2: hostile URLs never reach the request seam or the resolver', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(hostileUrl, { minLength: 1, maxLength: 4 }), publicIp, async (urls, ip) => {
        const rig = makeRig(() => [ip], 200, undefined);
        const stats = await run(rig, urls.map((u, i) => webhook(`wh_${i}`, u)), 3);
        expect(rig.requests).toEqual([]);
        expect(stats.delivered).toBe(0);
        expect(stats.failed).toBe(urls.length);
        // a URL the policy rejects is permanent: no retries, so one attempt per delivery at most
        expect(stats.attempts).toBeLessThanOrEqual(urls.length);
      }),
    );
  }, TIMEOUT);

  // Feature: change-watch, Property 2: Webhook delivery never targets an SSRF-rejected address
  it('Property 2: a name resolving to any reserved answer is never connected to', async () => {
    await fc.assert(
      fc.asyncProperty(
        hostname,
        fc.array(reservedIp, { minLength: 1, maxLength: 3 }),
        fc.array(publicIp, { minLength: 0, maxLength: 2 }),
        fc.boolean(),
        async (name, reserved, pub, reservedFirst) => {
          const answers = reservedFirst ? [...reserved, ...pub] : [...pub, ...reserved];
          const rig = makeRig(() => answers, 200, undefined);
          const stats = await run(rig, [webhook('wh', `https://${name}/hook`)], 3);
          expect(rig.requests).toEqual([]);
          expect(stats.delivered).toBe(0);
          expect(stats.failed).toBe(1);
        },
      ),
    );
  }, TIMEOUT);

  // Feature: change-watch, Property 2: Webhook delivery never targets an SSRF-rejected address
  it('Property 2: rebinding answers change per lookup, yet every request goes to a vetted address', async () => {
    const answerList = fc.oneof(
      fc.array(publicIp, { minLength: 1, maxLength: 3 }),
      fc.array(reservedIp, { minLength: 1, maxLength: 3 }),
      fc.tuple(publicIp, reservedIp).map(([p, r]) => [p, r]),
      fc.tuple(reservedIp, publicIp).map(([r, p]) => [r, p]),
      fc.constant<string[]>([]),
    );
    await fc.assert(
      fc.asyncProperty(
        hostname,
        fc.array(answerList, { minLength: 1, maxLength: 6 }),
        fc.constantFrom(200, 500, 503),
        async (name, sequence, status) => {
          const rig = makeRig((_n, call) => sequence[call % sequence.length] as string[], status, undefined);
          await run(rig, [webhook('wh', `https://${name}/hook`)], 4);
          assertOnlyVettedTargets(rig);
          for (const req of rig.requests) expect(req.servername).toBe(name);
        },
      ),
    );
  }, TIMEOUT);

  // Feature: change-watch, Property 2: Webhook delivery never targets an SSRF-rejected address
  it('Property 2: redirects are never followed, whatever the Location points at', async () => {
    const location = fc.oneof(
      reservedIp.map((ip) => (ip.includes(':') ? `https://[${ip}]/steal` : `https://${ip}/steal`)),
      fc.constantFrom('https://localhost/x', 'http://127.0.0.1/x', '/relative/path', '//169.254.169.254/x', 'https://2130706433/x'),
      hostname.map((h) => `https://${h}/other`),
    );
    await fc.assert(
      fc.asyncProperty(
        hostname,
        publicIp,
        location,
        fc.constantFrom(301, 302, 303, 307, 308),
        async (name, ip, loc, status) => {
          const rig = makeRig(() => [ip], status, loc);
          const stats = await run(rig, [webhook('wh', `https://${name}/hook`)], 3);
          // a redirect status is a permanent failure: one attempt, one request, to the original path only
          expect(stats.delivered).toBe(0);
          expect(stats.failed).toBe(1);
          expect(stats.attempts).toBe(1);
          expect(rig.requests).toHaveLength(1);
          expect(rig.requests[0]).toEqual({ host: ip, path: '/hook', servername: name });
          expect(rig.resolutions).toHaveLength(1);
        },
      ),
    );
  }, TIMEOUT);
});
