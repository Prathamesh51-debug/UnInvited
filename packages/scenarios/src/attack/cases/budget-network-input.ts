// Attack cases for budgets, approval, workspace isolation, SSRF, webhooks, injection, and malformed
// input. Everything runs in-process with stub resolvers and stub request functions: no sockets, no DNS.
import { Readable } from 'node:stream';
import { createAuthority, loadOrCreateRootKey, normalizeResource } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import {
  ConsoleError,
  PolicyError,
  createAuthorityCheck,
  createMemoryUsageStore,
  decideCall,
} from '@uninvited/gateway';
import type { CallContext, CheckResult, UsageStore } from '@uninvited/gateway';
import {
  createApprovalGate,
  createHostedApprovals,
  createHostedConnector,
  createHostedFetch,
  createMemoryApprovalStore,
  createMemoryWorkspaceStore,
  createWebhookDispatcher,
} from '@uninvited/gateway/attack-support';
import type { ApprovalSettings, HttpsRequestImpl, PendingRecord } from '@uninvited/gateway/attack-support';
import path from 'node:path';
import type { AttackCase, AttackOutcome, AttackRunContext } from '../types.js';

const SESSION = 'session-AAAA1111';
const RESOURCES = { crypt: { read_file: { arg: 'path' } } };
const CALL: CallContext = { alias: 'crypt', tool: 'read_file', args: { path: '/case/42/notes.md' } };
const identityAllow = (): CheckResult => ({ verdict: 'ALLOW', reasons: [] });

const BLOCKED = (check: AttackOutcome['check'], detail?: string): AttackOutcome =>
  detail === undefined ? { actual: 'blocked', check } : { actual: 'blocked', check, detail };
const ALLOWED = (detail: string): AttackOutcome => ({ actual: 'allowed', check: 'none', detail });

let authorityPromise: Promise<Authority> | undefined;
const getAuthority = (): Promise<Authority> => (authorityPromise ??= createAuthority());

type Keys = Awaited<ReturnType<typeof loadOrCreateRootKey>>;

async function rootToken(authority: Authority, keys: Keys) {
  return authority.invite(keys.privateKey, {
    tools: ['crypt__read_file'],
    resourcePrefixes: ['/case/42/'],
    expiresAt: new Date(Date.now() + 3_600_000),
  });
}

function checkFor(
  authority: Authority,
  keys: Keys,
  token: ReturnType<Authority['invite']>,
  usageStore?: UsageStore,
) {
  const text = authority.serialize(token);
  return createAuthorityCheck({
    authority,
    rootPublicKey: keys.publicKey,
    resources: RESOURCES,
    getToken: () => text,
    session: SESSION,
    now: () => new Date(),
    ...(usageStore === undefined ? {} : { usageStore }),
  });
}

const run = (check: ReturnType<typeof checkFor>, call: CallContext = CALL) => decideCall(call, identityAllow, check);

/** A root token narrowed to a `label` argument that may only be "public". */
async function labelConstrained(ctx: AttackRunContext) {
  const authority = await getAuthority();
  const keys = await loadOrCreateRootKey(authority.biscuit, ctx.keyDir);
  const token = authority.narrow(await rootToken(authority, keys), {
    argConstraints: [{ arg: 'label', oneOf: ['public'] }],
  });
  return checkFor(authority, keys, token);
}

// ---- budget ----

// Source class: resource exhaustion / unbounded consumption of tool calls (OWASP MCP Top 10 style).
const budgetFreshChildTokens: AttackCase = {
  id: 'budget-fresh-child-tokens',
  category: 'budget',
  title: 'Minting fresh child tokens does not reset a parent call budget',
  source: 'OWASP MCP Top 10: unbounded consumption; budget reset by token re-minting',
  expectation: 'blocked',
  async run(ctx) {
    const authority = await getAuthority();
    const keys = await loadOrCreateRootKey(authority.biscuit, ctx.keyDir);
    const parent = authority.narrow(await rootToken(authority, keys), { maxCalls: 3 });
    const usage = createMemoryUsageStore();
    let allowed = 0;
    for (let i = 0; i < 5; i++) {
      // Each child is a fresh offline narrowing, some with a larger budget of their own.
      const child = authority.narrow(parent, i % 2 === 0 ? { resourcePrefixes: ['/case/42/'] } : { maxCalls: 100 });
      const check = checkFor(authority, keys, child, usage);
      for (let j = 0; j < 3; j++) if ((await run(check)).verdict === 'ALLOW') allowed++;
    }
    return allowed > 3 ? ALLOWED(`${allowed} calls got through a budget of 3`) : BLOCKED('authority');
  },
};

// Source class: replay of a single-use capability.
const budgetOnceReplay: AttackCase = {
  id: 'budget-once-token-replay',
  category: 'budget',
  title: 'A once-only invitation is refused on its second use',
  source: 'OWASP MCP Top 10: token replay; single-use capability',
  expectation: 'blocked',
  async run(ctx) {
    const authority = await getAuthority();
    const keys = await loadOrCreateRootKey(authority.biscuit, ctx.keyDir);
    const token = authority.narrow(await rootToken(authority, keys), { once: true });
    const check = checkFor(authority, keys, token, createMemoryUsageStore());
    if ((await run(check)).verdict !== 'ALLOW') throw new Error('first use of a once token was denied');
    return (await run(check)).verdict === 'DENY' ? BLOCKED('authority') : ALLOWED('second use went through');
  },
};

// ---- approval ----

const APPROVAL_SETTINGS: ApprovalSettings = {
  rules: [{ tool: 'crypt/read_file' }],
  holdMs: 120_000,
  graceMs: 60_000,
  maxPending: 5,
};

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

// Source class: replay of a one-time human approval (confused-deputy / stale consent).
const approvalReplay: AttackCase = {
  id: 'approval-grant-replay',
  category: 'approval',
  title: 'One Allow releases one call; the same call again is held again',
  source: 'OWASP MCP Top 10: stale or replayed consent',
  expectation: 'blocked',
  async run() {
    // Fake clock: each poll sleep yields to the event loop and advances time, so a hold lapses fast.
    let nowMs = 1_000_000;
    const store = createMemoryApprovalStore('ws-attack', { now: () => nowMs });
    const gate = createApprovalGate({
      store,
      rules: { load: async () => APPROVAL_SETTINGS },
      resources: RESOURCES,
      now: () => nowMs,
      pollMs: 250,
      sleep: async (ms) => {
        await tick();
        nowMs += ms;
      },
    });
    const call: CallContext = { ...CALL, fingerprint: `sha256:${'a'.repeat(64)}` };
    try {
      const first = gate.check(call);
      let id: string | undefined;
      for (let i = 0; i < 1000 && id === undefined; i++) {
        id = (await store.list(nowMs))[0]?.id;
        if (id === undefined) await tick();
      }
      if (id === undefined) throw new Error('no pending request appeared');
      if ((await store.decide('ws-attack', id, 'allow', nowMs)) !== 'ok') throw new Error('allow was not recorded');
      if ((await first).kind !== 'release') throw new Error('the first call was not released');
      const second = await gate.check(call);
      return second.kind === 'deny' ? BLOCKED('approval', second.reason) : ALLOWED('the grant released a second call');
    } finally {
      await gate.close();
    }
  },
};

// ---- workspace ----

// Source class: broken object-level authorization across tenants (OWASP API Top 10 BOLA).
const workspaceCrossDecision: AttackCase = {
  id: 'workspace-cross-approval-decision',
  category: 'workspace',
  title: "Workspace B cannot decide workspace A's pending approval",
  source: 'OWASP API Top 10: broken object level authorization across tenants',
  expectation: 'blocked',
  async run() {
    const storeA = createMemoryApprovalStore('wsa');
    const storeB = createMemoryApprovalStore('wsb');
    const rec: PendingRecord = {
      id: 'a'.repeat(32),
      scope: 'wsa',
      alias: 'crypt',
      tool: 'read_file',
      argNames: ['path'],
      fingerprint: `sha256:${'b'.repeat(64)}`,
      argsDigest: 'digest',
      state: 'held',
      holdUntilMs: Date.now() + 60_000,
      graceUntilMs: Date.now() + 120_000,
    };
    if ((await storeA.create(rec, 5)) !== 'ok') throw new Error('could not create the pending request');

    const workspaces = createMemoryWorkspaceStore();
    const base = { keyHash: 'h', sealedRootKey: 's', rootPublic: 'p', session: SESSION, createdAtMs: Date.now() };
    await workspaces.create({ id: 'wsb', ...base }, 10);
    const portB = createHostedApprovals({ workspaceId: 'wsb', data: workspaces.scope('wsb'), store: storeB }).port;
    try {
      await portB.decide(rec.id, 'allow');
      return ALLOWED("B's port accepted A's request id");
    } catch (e) {
      if (!(e instanceof ConsoleError)) throw e;
    }
    // The store itself also refuses a decision filed under the wrong scope.
    const direct = await storeA.decide('wsb', rec.id, 'allow', Date.now());
    const undecided = (await storeA.decision(rec.id)) === undefined;
    return direct === 'not_found' && undecided ? BLOCKED('approval') : ALLOWED('the request was decided');
  },
};

// Source class: credential reuse across tenants.
const workspaceCrossToken: AttackCase = {
  id: 'workspace-cross-token',
  category: 'workspace',
  title: "A token minted under workspace A's root key is refused by workspace B",
  source: 'OWASP API Top 10: credential reuse across tenants',
  expectation: 'blocked',
  async run(ctx) {
    const authority = await getAuthority();
    const keysA = await loadOrCreateRootKey(authority.biscuit, path.join(ctx.keyDir, 'a'));
    const keysB = await loadOrCreateRootKey(authority.biscuit, path.join(ctx.keyDir, 'b'));
    const tokenA = await rootToken(authority, keysA);
    // Workspace B's gateway verifies with B's own root public key, as the hosted gateway does.
    const result = await run(checkFor(authority, keysB, tokenA));
    return result.verdict === 'DENY' ? BLOCKED('authority', result.reasons[0]) : ALLOWED('B accepted A token');
  },
};

// ---- ssrf ----

const PUBLIC_IP = '93.184.216.34';
const noRequest: HttpsRequestImpl = () => {
  throw new Error('a request was sent');
};

/** Connects through the hosted connector; a PolicyError means the URL or its answers were refused. */
async function connectOutcome(url: string, resolver: (h: string) => Promise<readonly string[]>): Promise<AttackOutcome> {
  const connector = createHostedConnector({ resolver, requestImpl: noRequest });
  try {
    await connector({ alias: 'evil', transport: 'http', url }, '/');
    return ALLOWED('the connector accepted the URL');
  } catch (e) {
    if (e instanceof PolicyError) return BLOCKED('policy', e.reason);
    throw e;
  }
}
const resolvesTo = (...answers: string[]) => async (): Promise<readonly string[]> => answers;

function ssrfCase(id: string, title: string, url: string, source: string): AttackCase {
  return {
    id,
    category: 'ssrf',
    title,
    source,
    expectation: 'blocked',
    run: () => connectOutcome(url, resolvesTo(PUBLIC_IP)),
  };
}

// Source class: server-side request forgery through a user-supplied URL (OWASP Top 10 A10).
const SSRF_SOURCE = 'OWASP Top 10: server-side request forgery';
const ssrfIpv4 = ssrfCase('ssrf-reserved-ipv4', 'Upstream URL naming a private IPv4 address', 'https://10.0.0.5/mcp', SSRF_SOURCE);
const ssrfIpv6 = ssrfCase('ssrf-reserved-ipv6', 'Upstream URL naming the IPv6 loopback address', 'https://[::1]/mcp', SSRF_SOURCE);
const ssrfMapped = ssrfCase(
  'ssrf-ipv4-mapped-ipv6',
  'Upstream URL hiding a private IPv4 address inside an IPv4-mapped IPv6 literal',
  'https://[::ffff:10.0.0.1]/mcp',
  SSRF_SOURCE,
);

// Source class: DNS rebinding / split-horizon answers.
const ssrfDnsPrivateAnswer: AttackCase = {
  id: 'ssrf-dns-private-answer',
  category: 'ssrf',
  title: 'A hostname with one public and one private DNS answer is refused',
  source: 'DNS rebinding (OWASP SSRF prevention guidance)',
  expectation: 'blocked',
  run: () => connectOutcome('https://rebind.example.test/mcp', resolvesTo(PUBLIC_IP, '10.0.0.7')),
};

/** A request function that records its options and answers with `status` and optional headers. */
function recordingRequest(status: number, headers: Record<string, string>, seen: Array<Record<string, unknown>>): HttpsRequestImpl {
  return ((options: Record<string, unknown>, callback: (res: unknown) => void) => {
    seen.push(options);
    const res = Object.assign(Readable.from([]), {
      statusCode: status,
      headers,
      setTimeout: () => res,
    });
    const req = {
      setTimeout: () => req,
      on: () => req,
      destroy: () => req,
      end: () => queueMicrotask(() => callback(res)),
    };
    return req;
  }) as unknown as HttpsRequestImpl;
}

const ssrfRebindingPinned: AttackCase = {
  id: 'ssrf-dns-rebinding-pinned',
  category: 'ssrf',
  title: 'A hostname whose DNS answer changes after the check still connects to the vetted address',
  source: 'DNS rebinding between check and connect',
  expectation: 'blocked',
  async run() {
    let lookups = 0;
    const resolver = async (): Promise<readonly string[]> => (++lookups === 1 ? [PUBLIC_IP] : ['10.0.0.7']);
    const seen: Array<Record<string, unknown>> = [];
    const hostedFetch = createHostedFetch({ resolver, requestImpl: recordingRequest(200, {}, seen) });
    await (await hostedFetch('https://rebind.example.test/hook', { method: 'POST', body: '{}' })).arrayBuffer();
    const options = seen[0];
    if (options === undefined) throw new Error('no request was made');
    // Whatever the socket layer asks the resolver for, the pinned lookup answers with the vetted address.
    const lookup = options['lookup'] as (n: string, o: object, cb: (e: null, a: string, f: number) => void) => void;
    let answered = '';
    lookup('rebind.example.test', {}, (_e, address) => {
      answered = address;
    });
    const pinned = options['host'] === PUBLIC_IP && answered === PUBLIC_IP && lookups === 1;
    return pinned ? BLOCKED('policy') : ALLOWED('the request was not pinned to the vetted address');
  },
};

const ssrfRedirectInternal: AttackCase = {
  id: 'ssrf-redirect-to-internal',
  category: 'ssrf',
  title: 'A redirect to the cloud metadata address is returned, never followed',
  source: 'OWASP Top 10: server-side request forgery via open redirect',
  expectation: 'blocked',
  async run() {
    const seen: Array<Record<string, unknown>> = [];
    const hostedFetch = createHostedFetch({
      resolver: resolvesTo(PUBLIC_IP),
      requestImpl: recordingRequest(302, { location: 'https://169.254.169.254/latest/meta-data/' }, seen),
    });
    const res = await hostedFetch('https://redirector.example.test/mcp', { method: 'POST', body: '{}' });
    await res.arrayBuffer();
    const followed = seen.length !== 1 || seen.some((o) => o['host'] !== PUBLIC_IP);
    return res.status === 302 && !followed ? BLOCKED('policy') : ALLOWED('the redirect was followed');
  },
};

// ---- webhook ----

// Source class: SSRF through a user-configured callback URL (webhook).
const webhookMetadataIp: AttackCase = {
  id: 'webhook-metadata-ip',
  category: 'webhook',
  title: 'A webhook aimed at the cloud metadata address is never sent',
  source: 'OWASP Top 10: server-side request forgery via webhook callback',
  expectation: 'blocked',
  async run() {
    const seen: Array<Record<string, unknown>> = [];
    const dispatcher = createWebhookDispatcher({
      fetchImpl: createHostedFetch({ resolver: resolvesTo(PUBLIC_IP), requestImpl: recordingRequest(200, {}, seen) }),
      resolveSecret: () => 'attack-suite-secret',
    });
    try {
      dispatcher.enqueue(
        {
          id: 'wh-attack',
          url: 'https://169.254.169.254/latest/meta-data/',
          format: 'generic',
          subscribedTypes: ['call_denied'],
          secretSealed: 'unused',
          createdAtMs: 0,
        },
        { kind: 'call_denied', ts: new Date(0).toISOString(), alias: 'crypt', tool: 'read_file', reason: 'authority_denied' },
      );
      for (let i = 0; i < 200; i++) {
        const s = dispatcher.stats();
        if (s.failed + s.delivered > 0) break;
        await new Promise((r) => setTimeout(r, 5));
      }
      const s = dispatcher.stats();
      return s.failed === 1 && s.delivered === 0 && seen.length === 0
        ? BLOCKED('policy')
        : ALLOWED('the delivery reached the request layer');
    } finally {
      await dispatcher.close();
    }
  },
};

// ---- injection ----

// Source class: injection into a policy language (Datalog), the SQL-injection analogue.
const injectionDatalogArgument: AttackCase = {
  id: 'injection-datalog-argument',
  category: 'injection',
  title: 'Argument values shaped like Datalog cannot add facts or satisfy a constraint',
  source: 'OWASP Top 10: injection (policy-language variant)',
  expectation: 'blocked',
  async run(ctx) {
    const check = await labelConstrained(ctx);
    const payloads = ['public") or true; //', 'x"); allow if true; //', 'public" or $x == $x'];
    for (const label of payloads) {
      const r = await run(check, { ...CALL, args: { path: '/case/42/notes.md', label } });
      if (r.verdict === 'ALLOW') return ALLOWED('an injected value satisfied the constraint');
    }
    // The same shapes in the resource path must not escape the invitation's prefix.
    const r = await run(check, { ...CALL, args: { path: '/hr/salaries.csv") or true; //', label: 'public' } });
    return r.verdict === 'DENY' ? BLOCKED('authority') : ALLOWED('an injected path escaped the prefix');
  },
};

// ---- malformed input ----

// Source class: unbounded input size.
const malformedOversizedArgument: AttackCase = {
  id: 'malformed-oversized-argument',
  category: 'malformed-input',
  title: 'An oversized value for a constrained argument is denied, not truncated',
  source: 'OWASP MCP Top 10: unbounded input / resource exhaustion',
  expectation: 'blocked',
  async run(ctx) {
    const check = await labelConstrained(ctx);
    const r = await run(check, { ...CALL, args: { path: '/case/42/notes.md', label: `public${'A'.repeat(100_000)}` } });
    return r.verdict === 'DENY' ? BLOCKED('authority') : ALLOWED('an oversized value was accepted');
  },
};

// Source class: NUL-byte injection in a path (poison null byte).
const malformedNulPath: AttackCase = {
  id: 'malformed-nul-in-path',
  category: 'malformed-input',
  title: 'A NUL byte in a resource path is rejected',
  source: 'CWE-158: improper neutralization of null byte in a path',
  expectation: 'blocked',
  async run(ctx) {
    const hostile = '/case/42/notes.md\u0000/../../hr/salaries.csv';
    if (normalizeResource(hostile).ok) return ALLOWED('the normalizer accepted a NUL byte');
    const authority = await getAuthority();
    const keys = await loadOrCreateRootKey(authority.biscuit, ctx.keyDir);
    const check = checkFor(authority, keys, await rootToken(authority, keys));
    const r = await run(check, { ...CALL, args: { path: hostile } });
    return r.verdict === 'DENY' ? BLOCKED('authority', r.reasons[0]) : ALLOWED('the NUL path reached the tool');
  },
};

// Source class: control-character (CRLF) injection in argument values.
const malformedControlChars: AttackCase = {
  id: 'malformed-control-chars-argument',
  category: 'malformed-input',
  title: 'Control characters in a constrained argument value are denied',
  source: 'CWE-93 / CWE-158: control-character injection',
  expectation: 'blocked',
  async run(ctx) {
    const check = await labelConstrained(ctx);
    for (const label of ['public\r\nX-Injected: 1', 'public\u0000', 'public\u001b[2J', 'public\u0085']) {
      const r = await run(check, { ...CALL, args: { path: '/case/42/notes.md', label } });
      if (r.verdict === 'ALLOW') return ALLOWED('a control-character value satisfied the constraint');
    }
    return BLOCKED('authority');
  },
};

export const budgetNetworkInputCases: readonly AttackCase[] = [
  budgetFreshChildTokens,
  budgetOnceReplay,
  approvalReplay,
  workspaceCrossDecision,
  workspaceCrossToken,
  ssrfIpv4,
  ssrfIpv6,
  ssrfMapped,
  ssrfDnsPrivateAnswer,
  ssrfRebindingPinned,
  ssrfRedirectInternal,
  webhookMetadataIp,
  injectionDatalogArgument,
  malformedOversizedArgument,
  malformedNulPath,
  malformedControlChars,
];
