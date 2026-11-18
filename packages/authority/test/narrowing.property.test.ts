import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { createAuthority } from '../src/authority.js';
import type { Authority, AuthzRequest, Invitation, NarrowSpec } from '../src/authority.js';

const NOW = new Date('2026-12-01T00:00:00Z');
const MIN = 60 * 1000;
const FP_A = `sha256:${'a'.repeat(64)}`;
const FP_B = `sha256:${'b'.repeat(64)}`;

const TOOLS = ['crypt__read_file', 'crypt__list_files', 'mail__send_export'] as const;
const PREFIXES = ['/case/42/', '/case/42/sub/', '/case/43/', '/hr/'] as const;
const SESSIONS = ['session-aaaa', 'session-bbbb'] as const;
const FPS = [FP_A, FP_B] as const;
const EXPIRY_MIN = [30, 60, 120] as const;

let auth: Authority;
let priv: never;

beforeAll(async () => {
  auth = await createAuthority({ now: () => NOW });
  const b = auth.biscuit;
  const kp = new b.KeyPair(b.SignatureAlgorithm.Ed25519);
  priv = kp.getPrivateKey() as never;
});

const subset = <T>(xs: readonly T[]): fc.Arbitrary<T[]> =>
  fc.subarray([...xs], { minLength: 1 });

const fpMap = fc
  .array(fc.tuple(fc.constantFrom(...TOOLS), fc.constantFrom(...FPS)), { minLength: 1, maxLength: 3 })
  .map((entries) => Object.fromEntries(entries) as Record<string, string>);

const expiry = fc.constantFrom(...EXPIRY_MIN).map((m) => new Date(NOW.getTime() + m * MIN));

const rootSpec = fc.record({
  tools: subset(TOOLS),
  resourcePrefixes: subset(PREFIXES),
  expiresAt: expiry,
  session: fc.option(fc.constantFrom(...SESSIONS), { nil: undefined }),
  fingerprints: fc.option(fpMap, { nil: undefined }),
});

const narrowSpec: fc.Arbitrary<NarrowSpec> = fc
  .record({
    tools: fc.option(subset(TOOLS), { nil: undefined }),
    resourcePrefixes: fc.option(subset(PREFIXES), { nil: undefined }),
    expiresAt: fc.option(expiry, { nil: undefined }),
    session: fc.option(fc.constantFrom(...SESSIONS), { nil: undefined }),
    fingerprints: fc.option(fpMap, { nil: undefined }),
  })
  .filter((s) => Object.values(s).some((v) => v !== undefined))
  .map((s) => {
    const out: NarrowSpec = {};
    if (s.tools !== undefined) out.tools = s.tools;
    if (s.resourcePrefixes !== undefined) out.resourcePrefixes = s.resourcePrefixes;
    if (s.expiresAt !== undefined) out.expiresAt = s.expiresAt;
    if (s.session !== undefined) out.session = s.session;
    if (s.fingerprints !== undefined) out.fingerprints = s.fingerprints;
    return out;
  });

const request: fc.Arbitrary<AuthzRequest> = fc
  .record({
    tool: fc.constantFrom(...TOOLS),
    prefix: fc.constantFrom(...PREFIXES, '/other/'),
    leaf: fc.constantFrom('x.md', 'sub/y.md'),
    fingerprint: fc.option(fc.constantFrom(...FPS), { nil: undefined }),
    session: fc.option(fc.constantFrom(...SESSIONS), { nil: undefined }),
    later: fc.constantFrom(0, 45, 90, 150),
  })
  .map((r) => {
    const [server, tool] = r.tool.split('__') as [string, string];
    const req: AuthzRequest = {
      server,
      tool,
      resource: r.prefix + r.leaf,
      now: new Date(NOW.getTime() + r.later * MIN),
    };
    if (r.fingerprint !== undefined) req.fingerprint = r.fingerprint;
    if (r.session !== undefined) req.session = r.session;
    return req;
  });

describe('narrowing properties', () => {
  // Feature: authority, Property 1: P1 Narrowing never widens
  it('P1: narrowing never widens', () => {
    fc.assert(
      fc.property(rootSpec, fc.array(narrowSpec, { minLength: 1, maxLength: 4 }), request, (root, specs, req) => {
        const spec = { ...root };
        if (spec.session === undefined) delete spec.session;
        if (spec.fingerprints === undefined) delete spec.fingerprints;
        const chain: Invitation[] = [auth.invite(priv, spec as never)];
        for (const s of specs) chain.push(auth.narrow(chain[chain.length - 1] as Invitation, s));
        const verdicts = chain.map((t) => auth.authorize(t, req).verdict);
        for (let i = 1; i < verdicts.length; i++) {
          // child ALLOW implies every ancestor ALLOW; equivalently a parent DENY stays a DENY below it
          if (verdicts[i] === 'ALLOW') {
            for (let j = 0; j < i; j++) expect(verdicts[j]).toBe('ALLOW');
          }
          if (verdicts[i - 1] === 'DENY') expect(verdicts[i]).toBe('DENY');
        }
      }),
    );
  });
});
