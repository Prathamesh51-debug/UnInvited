// Feature: engine-remote-rules, Property 1 and Property 2 (task 6.2).
//
// Property 1: random narrowing chains that mix tools, prefixes, argument constraints (oneOf and
// suffix), UTC windows and expiry never widen: a child ALLOW implies every ancestor ALLOW.
// Property 2: argument values with control characters (C0, DEL, C1, NUL) or an `ed25519/` prefix are
// always rejected, and suffix rules cannot be bypassed by ASCII case variants or trailing padding.
//
// NOT covered (do not read this suite as a claim about them):
//  - Unicode lookalikes (homoglyphs such as Cyrillic "а" for Latin "a").
//  - Unicode normalization forms (NFC/NFD, NFKC); values are compared as UTF-16 code units.
//  - Non-ASCII case folding (e.g. "İ", "ß", final sigma); case variants here are ASCII only.
//  - Bidi/format characters outside the C0/DEL/C1 ranges (U+200B, U+202E, U+FEFF, ...).
//  - Call budgets (maxCalls/once): authorize does not decide them; see tasks 7.1/7.2.
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { createAuthority, InvitationError } from '../src/authority.js';
import type { Authority, AuthzRequest, Invitation, NarrowSpec } from '../src/authority.js';

const NOW = new Date('2026-12-01T00:00:00Z');
const MIN = 60 * 1000;
const FP = `sha256:${'a'.repeat(64)}`;
const TOOLS = ['crypt__read_file', 'crypt__list_files', 'mail__send_export'] as const;
const PREFIXES = ['/case/42/', '/case/42/sub/', '/case/43/', '/hr/'] as const;
const EXPIRY_MIN = [30, 600, 1800, 4000] as const;
const ONE_OF = ['alpha.md', 'Alpha.md', 'beta.txt', 'x'] as const;
const SUFFIXES = ['.md', '.TXT', 'a.md'] as const;
const ARG_NAMES = ['file', 'mode'] as const;
const ARG_POOL = ['alpha.md', 'ALPHA.MD', 'Alpha.md', 'beta.txt', 'BETA.TXT', 'x', 'x.md', 'notes.md ', 'zip'] as const;

let auth: Authority;
let priv: never;

beforeAll(async () => {
  auth = await createAuthority({ now: () => NOW });
  const b = auth.biscuit;
  priv = new b.KeyPair(b.SignatureAlgorithm.Ed25519).getPrivateKey() as never;
});

const subset = <T>(xs: readonly T[]): fc.Arbitrary<T[]> => fc.subarray([...xs], { minLength: 1 });
const expiry = fc.constantFrom(...EXPIRY_MIN).map((m) => new Date(NOW.getTime() + m * MIN));
const minuteOfDay = fc.integer({ min: 0, max: 1439 });

const argConstraint = fc
  .record({
    arg: fc.constantFrom(...ARG_NAMES),
    oneOf: fc.option(subset(ONE_OF), { nil: undefined }),
    suffix: fc.option(fc.constantFrom(...SUFFIXES), { nil: undefined }),
  })
  .filter((c) => c.oneOf !== undefined || c.suffix !== undefined)
  .map((c) => {
    const out: { arg: string; oneOf?: string[]; suffix?: string } = { arg: c.arg };
    if (c.oneOf !== undefined) out.oneOf = c.oneOf;
    if (c.suffix !== undefined) out.suffix = c.suffix;
    return out;
  });

const narrowSpec: fc.Arbitrary<NarrowSpec> = fc
  .record({
    tools: fc.option(subset(TOOLS), { nil: undefined }),
    resourcePrefixes: fc.option(subset(PREFIXES), { nil: undefined }),
    expiresAt: fc.option(expiry, { nil: undefined }),
    argConstraints: fc.option(fc.array(argConstraint, { minLength: 1, maxLength: 3 }), { nil: undefined }),
    window: fc.option(
      fc.record({ startMinute: minuteOfDay, endMinute: minuteOfDay }).filter((w) => w.startMinute !== w.endMinute),
      { nil: undefined },
    ),
  })
  .filter((s) => Object.values(s).some((v) => v !== undefined))
  .map((s) => {
    const out: NarrowSpec = {};
    if (s.tools !== undefined) out.tools = s.tools;
    if (s.resourcePrefixes !== undefined) out.resourcePrefixes = s.resourcePrefixes;
    if (s.expiresAt !== undefined) out.expiresAt = s.expiresAt;
    if (s.argConstraints !== undefined) out.argConstraints = s.argConstraints;
    if (s.window !== undefined) out.window = s.window;
    return out;
  });

const request: fc.Arbitrary<AuthzRequest> = fc
  .record({
    tool: fc.constantFrom(...TOOLS),
    prefix: fc.constantFrom(...PREFIXES, '/other/'),
    leaf: fc.constantFrom('x.md', 'sub/y.md'),
    // offset in minutes from NOW, spanning several UTC days so windows and expiries both bite
    later: fc.integer({ min: 0, max: 5000 }),
    argValues: fc.option(
      fc.dictionary(fc.constantFrom(...ARG_NAMES), fc.constantFrom(...ARG_POOL), { maxKeys: 2 }),
      { nil: undefined },
    ),
  })
  .map((r) => {
    const [server, tool] = r.tool.split('__') as [string, string];
    const req: AuthzRequest = {
      server,
      tool,
      resource: r.prefix + r.leaf,
      now: new Date(NOW.getTime() + r.later * MIN),
    };
    if (r.argValues !== undefined) req.argValues = r.argValues;
    return req;
  });

const CONTROL_CODES = [
  ...Array.from({ length: 0x20 }, (_, i) => i),
  ...Array.from({ length: 0x21 }, (_, i) => 0x7f + i),
];
const controlChar = fc.constantFrom(...CONTROL_CODES).map((c) => String.fromCharCode(c));
const safeBit = fc.stringMatching(/^[a-z0-9._-]{0,8}$/);

function caseVariant(text: string, flips: readonly boolean[]): string {
  return [...text].map((ch, i) => (flips[i % Math.max(1, flips.length)] ? ch.toUpperCase() : ch.toLowerCase())).join('');
}

describe('narrow-rules properties', () => {
  // Feature: engine-remote-rules, Property 1: Richer narrowing never widens
  it('Property 1: richer narrowing never widens', { timeout: 15_000 }, () => {
    fc.assert(
      fc.property(
        subset(TOOLS),
        subset(PREFIXES),
        fc.array(narrowSpec, { minLength: 1, maxLength: 4 }),
        request,
        (tools, prefixes, specs, req) => {
          const chain: Invitation[] = [
            auth.invite(priv, {
              tools,
              resourcePrefixes: prefixes,
              expiresAt: new Date(NOW.getTime() + 5000 * MIN),
              fingerprints: Object.fromEntries(tools.map((t) => [t, FP])),
            }),
          ];
          for (const s of specs) chain.push(auth.narrow(chain[chain.length - 1] as Invitation, s));
          const full = { ...req, fingerprint: FP };
          const verdicts = chain.map((t) => auth.authorize(t, full).verdict);
          for (let i = 1; i < verdicts.length; i++) {
            if (verdicts[i] === 'ALLOW') {
              for (let j = 0; j < i; j++) expect(verdicts[j]).toBe('ALLOW');
            }
          }
        },
      ),
    );
  });

  // Feature: engine-remote-rules, Property 2: Argument constraints reject every hostile value and cannot be bypassed by case or padding
  it('Property 2: control-character and ed25519/ argument values are always rejected', () => {
    fc.assert(
      fc.property(
        safeBit,
        controlChar,
        safeBit,
        fc.boolean(),
        fc.constantFrom('ed25519/', 'ED25519/', 'Ed25519/'),
        safeBit,
        fc.constantFrom(...ARG_NAMES),
        (a, ctrl, b, narrowed, keyPrefix, rest, name) => {
          let token = auth.invite(priv, {
            tools: ['crypt__read_file'],
            resourcePrefixes: ['/case/42/'],
            expiresAt: new Date(NOW.getTime() + 60 * MIN),
          });
          if (narrowed) token = auth.narrow(token, { argConstraints: [{ arg: name, suffix: '' + (b || 'x') }] });
          const base = { server: 'crypt', tool: 'read_file', resource: '/case/42/x.md', now: NOW };
          for (const value of [a + ctrl + b, keyPrefix + rest]) {
            const r = auth.authorize(token, { ...base, argValues: { [name]: value } });
            expect(r.verdict).toBe('DENY');
            expect(r.reason).toBe('request_invalid');
          }
          // hostile declared constraint values cannot be built into a token
          for (const bad of [a + ctrl + b, keyPrefix + rest]) {
            for (const c of [{ arg: name, oneOf: [bad] }, { arg: name, suffix: bad || ctrl }]) {
              expect(() => auth.narrow(token, { argConstraints: [c] })).toThrow(InvitationError);
            }
          }
        },
      ),
    );
  });

  // Feature: engine-remote-rules, Property 2: suffix matching cannot be bypassed by case or padding
  it('Property 2: suffix matching ignores ASCII case but not padding or other endings', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('.md', '.TXT', '.Pdf'),
        safeBit,
        fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
        fc.constantFrom(' ', '  ', '.x', 'z'),
        (suffix, stem, flips, pad) => {
          const token = auth.narrow(
            auth.invite(priv, {
              tools: ['crypt__read_file'],
              resourcePrefixes: ['/case/42/'],
              expiresAt: new Date(NOW.getTime() + 60 * MIN),
            }),
            { argConstraints: [{ arg: 'file', suffix }] },
          );
          const base = { server: 'crypt', tool: 'read_file', resource: '/case/42/x.md', now: NOW };
          const check = (value: string) => auth.authorize(token, { ...base, argValues: { file: value } }).verdict;
          // any ASCII case variant of the suffix still matches
          expect(check(stem + caseVariant(suffix, flips))).toBe('ALLOW');
          // padding or a different ending never matches
          expect(check(stem + caseVariant(suffix, flips) + pad)).toBe('DENY');
          // missing argument never satisfies the constraint
          expect(auth.authorize(token, base).verdict).toBe('DENY');
        },
      ),
    );
  });
});
