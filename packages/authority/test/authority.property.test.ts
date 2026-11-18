import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { createAuthority } from '../src/authority.js';
import type { Authority, AuthzRequest } from '../src/authority.js';
import { normalizeResource } from '../src/normalize.js';

const NOW = new Date('2026-12-01T00:00:00Z');
const MIN = 60 * 1000;
const FP_A = `sha256:${'a'.repeat(64)}`;
const FP_B = `sha256:${'b'.repeat(64)}`;
const TOOLS = ['crypt__read_file', 'crypt__list_files', 'mail__send_export'] as const;
const PREFIXES = ['/case/42/', '/case/42/sub/', '/case/43/', '/hr/'] as const;
const SESSIONS = ['session-aaaa', 'session-bbbb'] as const;

let auth: Authority;
let priv: never;
let pub: never;

beforeAll(async () => {
  auth = await createAuthority({ now: () => NOW });
  const b = auth.biscuit;
  const kp = new b.KeyPair(b.SignatureAlgorithm.Ed25519);
  priv = kp.getPrivateKey() as never;
  pub = kp.getPublicKey() as never;
});

const safeSegment = fc.stringMatching(/^[A-Za-z0-9_-]{1,12}(\.[A-Za-z0-9]{1,4})?$/);
const hostileSegment = fc.constantFrom(
  '..', '.', '', '%2F', '%2f', '%5C', '%5c', '%252F', '%252f', '%2e%2e', '%2E', '\\',
  '\u0000', '\u001f', '\u007f', '.. ', ' ..', '. ', '...', ' ', 'a b', 'é', '%41',
);
const segment = fc.oneof({ weight: 3, arbitrary: safeSegment }, { weight: 2, arbitrary: hostileSegment });
const prefixArb = fc
  .array(safeSegment, { minLength: 0, maxLength: 3 })
  .map((segs) => '/' + segs.map((s) => s + '/').join(''));

const asReq = (tool: string, resource: string, extra: Partial<AuthzRequest> = {}): AuthzRequest => {
  const [server, name] = tool.split('__') as [string, string];
  return { server, tool: name, resource, now: NOW, ...extra };
};

describe('authority properties', () => {
  // Feature: authority, Property 2: NORM An accepted path stays inside its prefix
  it('NORM: end to end, ALLOW exactly when accepted and inside the prefix', () => {
    fc.assert(
      fc.property(prefixArb, fc.array(segment, { maxLength: 6 }), fc.boolean(), fc.boolean(), (prefix, segs, near, reuse) => {
        const base = near && prefix !== '/' ? prefix.slice(0, -1) + '0/' : prefix;
        const p = (reuse ? base : '/') + segs.join('/');
        const token = auth.invite(priv, {
          tools: ['crypt__read_file'],
          resourcePrefixes: [prefix],
          expiresAt: new Date(NOW.getTime() + 60 * MIN),
        });
        const res = auth.authorize(token, asReq('crypt__read_file', p));
        const expected = normalizeResource(p).ok && p.startsWith(prefix);
        expect(res.verdict === 'ALLOW').toBe(expected);
      }),
    );
  });

  // Feature: authority, Property 3: Session binding
  it('Property 3: session binding', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...SESSIONS),
        fc.constantFrom(...TOOLS),
        fc.constantFrom(...PREFIXES),
        fc.constantFrom('x.md', 'sub/y.md'),
        fc.boolean(),
        (a, tool, prefix, leaf, viaNarrow) => {
          const b = a === SESSIONS[0] ? SESSIONS[1] : SESSIONS[0];
          const spec = { tools: [tool], resourcePrefixes: [prefix], expiresAt: new Date(NOW.getTime() + 60 * MIN) };
          const token = viaNarrow
            ? auth.narrow(auth.invite(priv, spec), { session: a })
            : auth.invite(priv, { ...spec, session: a });
          const resource = prefix + leaf;
          expect(auth.authorize(token, asReq(tool, resource, { session: a })).verdict).toBe('ALLOW');
          expect(auth.authorize(token, asReq(tool, resource, { session: b })).verdict).toBe('DENY');
          expect(auth.authorize(token, asReq(tool, resource)).verdict).toBe('DENY');
        },
      ),
    );
  });

  // Feature: authority, Property 4: Serialization round trip
  it('Property 4: serialization round trip', () => {
    const narrowArb = fc.record({
      tools: fc.subarray([...TOOLS], { minLength: 1 }),
      resourcePrefixes: fc.subarray([...PREFIXES], { minLength: 1 }),
      session: fc.constantFrom(...SESSIONS),
      fp: fc.constantFrom(FP_A, FP_B),
    });
    fc.assert(
      fc.property(
        fc.subarray([...TOOLS], { minLength: 1 }),
        fc.subarray([...PREFIXES], { minLength: 1 }),
        fc.array(narrowArb, { maxLength: 3 }),
        fc.constantFrom(...TOOLS),
        fc.constantFrom(...PREFIXES, '/other/'),
        fc.option(fc.constantFrom(...SESSIONS), { nil: undefined }),
        fc.option(fc.constantFrom(FP_A, FP_B), { nil: undefined }),
        (tools, prefixes, narrows, tool, prefix, session, fingerprint) => {
          let token = auth.invite(priv, {
            tools,
            resourcePrefixes: prefixes,
            expiresAt: new Date(NOW.getTime() + 60 * MIN),
          });
          for (const n of narrows) {
            token = auth.narrow(token, {
              tools: n.tools,
              resourcePrefixes: n.resourcePrefixes,
              session: n.session,
              fingerprints: { [n.tools[0] as string]: n.fp },
            });
          }
          const reparsed = auth.parse(auth.serialize(token), pub);
          const extra: Partial<AuthzRequest> = {};
          if (session !== undefined) extra.session = session;
          if (fingerprint !== undefined) extra.fingerprint = fingerprint;
          const req = asReq(tool, prefix + 'x.md', extra);
          const a = auth.authorize(token, req);
          const b = auth.authorize(reparsed, req);
          expect(b.verdict).toBe(a.verdict);
          expect(b.reason).toBe(a.reason);
          expect(b.blocks).toBe(a.blocks);
        },
      ),
    );
  });
});
