import { randomBytes } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CryptoError,
  deriveSubkeys,
  hashWorkspaceKey,
  newWorkspaceKey,
  open,
  parseWorkspaceKey,
  seal,
  verifyWorkspaceKey,
  type SealContext,
  type Subkeys,
} from '../../src/hosted/crypto.js';

const TIMEOUT = 60_000;

const keysFrom = (bytes: Buffer): Subkeys => deriveSubkeys(bytes.toString('base64'));

const masterBytes = fc.uint8Array({ minLength: 32, maxLength: 32 }).map((u) => Buffer.from(u));
const keysArb = masterBytes.map(keysFrom);
const plaintextArb = fc.oneof(fc.string({ unit: 'grapheme', maxLength: 200 }), fc.string({ unit: 'binary-ascii', maxLength: 200 }));
const noPipe = fc.string({ minLength: 1, maxLength: 24 }).filter((s) => !s.includes('|'));
const labelArb = fc.option(fc.string({ maxLength: 24 }), { nil: undefined });
const ctxArb: fc.Arbitrary<SealContext> = fc
  .record({ purpose: noPipe, workspaceId: noPipe, label: labelArb })
  .map(({ label, ...rest }) => (label === undefined ? rest : { ...rest, label }));

const sameContext = (a: SealContext, b: SealContext): boolean =>
  a.purpose === b.purpose && a.workspaceId === b.workspaceId && (a.label ?? '') === (b.label ?? '');

function expectClosed(fn: () => unknown): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(CryptoError);
    expect((e as CryptoError).code).toBe('open_failed');
    return;
  }
  expect.unreachable('open accepted a value it must reject');
}

const sealed = fc.record({ keys: keysArb, ctx: ctxArb, plaintext: plaintextArb }).map((r) => ({
  ...r,
  envelope: seal(r.keys, r.ctx, r.plaintext),
}));

const parts = (env: string): [string, string, string, string] => env.split('.') as [string, string, string, string];

describe('crypto properties', () => {
  // Feature: hosted-mode, Property 3: Encryption round-trips and rejects tampering
  // **Validates: Requirements 4.1, 4.2, 4.3**
  it('Property 3: open(seal(x)) returns x for arbitrary plaintexts and contexts', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(keysArb, ctxArb, plaintextArb, (keys, ctx, plaintext) => {
        const env = seal(keys, ctx, plaintext);
        expect(env).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+$/);
        expect(open(keys, ctx, env)).toBe(plaintext);
      }),
    );
  });

  it('Property 3: flipping any single bit of nonce, ciphertext or tag is rejected', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(sealed, fc.nat(2), fc.nat(), fc.nat(7), ({ keys, ctx, envelope }, which, at, bit) => {
        const p = parts(envelope);
        const idx = (1 + which) as 1 | 2 | 3;
        const bytes = Buffer.from(p[idx], 'base64url');
        fc.pre(bytes.length > 0);
        bytes[at % bytes.length] = bytes[at % bytes.length]! ^ (1 << bit);
        p[idx] = bytes.toString('base64url');
        expectClosed(() => open(keys, ctx, p.join('.')));
      }),
    );
  });

  it('Property 3: replacing any byte with a different value is rejected', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(sealed, fc.nat(2), fc.nat(), fc.integer({ min: 1, max: 255 }), ({ keys, ctx, envelope }, which, at, delta) => {
        const p = parts(envelope);
        const idx = (1 + which) as 1 | 2 | 3;
        const bytes = Buffer.from(p[idx], 'base64url');
        fc.pre(bytes.length > 0);
        bytes[at % bytes.length] = (bytes[at % bytes.length]! + delta) & 0xff;
        p[idx] = bytes.toString('base64url');
        expectClosed(() => open(keys, ctx, p.join('.')));
      }),
    );
  });

  it('Property 3: truncating the envelope at any point is rejected', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(sealed, fc.nat(), ({ keys, ctx, envelope }, cut) => {
        const n = cut % envelope.length; // 0..length-1 characters kept
        expectClosed(() => open(keys, ctx, envelope.slice(0, n)));
      }),
    );
  });

  it('Property 3: truncating or extending any part by whole bytes is rejected', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(
        sealed,
        fc.nat(2),
        fc.boolean(),
        fc.uint8Array({ minLength: 1, maxLength: 8 }),
        ({ keys, ctx, envelope }, which, grow, extra) => {
          const p = parts(envelope);
          const idx = (1 + which) as 1 | 2 | 3;
          const bytes = Buffer.from(p[idx], 'base64url');
          if (grow) p[idx] = Buffer.concat([bytes, Buffer.from(extra)]).toString('base64url');
          else {
            fc.pre(bytes.length > 0);
            p[idx] = bytes.subarray(0, bytes.length - (1 + (extra[0]! % bytes.length))).toString('base64url');
          }
          expectClosed(() => open(keys, ctx, p.join('.')));
        },
      ),
    );
  });

  it('Property 3: appending characters or extra parts is rejected', { timeout: TIMEOUT }, () => {
    const tail = fc.stringMatching(/^[A-Za-z0-9_-]{1,12}$/);
    fc.assert(
      fc.property(sealed, tail, fc.boolean(), ({ keys, ctx, envelope }, t, asPart) => {
        expectClosed(() => open(keys, ctx, envelope + (asPart ? '.' : '') + t));
        expectClosed(() => open(keys, ctx, envelope + '.'));
      }),
    );
  });

  it('Property 3: swapping any two differing parts is rejected', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(sealed, fc.constantFrom<[1 | 2 | 3, 1 | 2 | 3]>([1, 2], [1, 3], [2, 3]), ({ keys, ctx, envelope }, [a, b]) => {
        const p = parts(envelope);
        fc.pre(p[a] !== p[b]);
        [p[a], p[b]] = [p[b], p[a]];
        expectClosed(() => open(keys, ctx, p.join('.')));
      }),
    );
  });

  it('Property 3: any version other than v1 is rejected', { timeout: TIMEOUT }, () => {
    const versions = fc.oneof(
      fc.constantFrom('', 'v0', 'v2', 'V1', 'v1 ', ' v1', 'v01', 'v1\0', 'v'),
      fc.stringMatching(/^[A-Za-z0-9_-]{0,6}$/).filter((v) => v !== 'v1'),
    );
    fc.assert(
      fc.property(sealed, versions, ({ keys, ctx, envelope }, v) => {
        const p = parts(envelope);
        p[0] = v;
        expectClosed(() => open(keys, ctx, p.join('.')));
      }),
    );
  });

  it('Property 3: re-encoding the parts (standard base64, padding, hex, case) is rejected', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(sealed, fc.constantFrom('base64', 'base64-no-pad', 'hex', 'upper', 'lower'), ({ keys, ctx, envelope }, enc) => {
        const p = parts(envelope);
        const re = (s: string): string => {
          const b = Buffer.from(s, 'base64url');
          switch (enc) {
            case 'base64':
              return b.toString('base64'); // padded, + and /
            case 'base64-no-pad':
              return b.toString('base64').replace(/=+$/, '');
            case 'hex':
              return b.toString('hex');
            case 'upper':
              return s.toUpperCase();
            default:
              return s.toLowerCase();
          }
        };
        const out = [p[0], re(p[1]), re(p[2]), re(p[3])].join('.');
        fc.pre(out !== envelope);
        expectClosed(() => open(keys, ctx, out));
      }),
    );
  });

  it('Property 3: non-canonical base64url (nonzero spare bits in the last character) is rejected', { timeout: TIMEOUT }, () => {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    fc.assert(
      fc.property(sealed, fc.nat(2), fc.nat(63), ({ keys, ctx, envelope }, which, ch) => {
        const p = parts(envelope);
        const idx = (1 + which) as 1 | 2 | 3;
        const part = p[idx];
        fc.pre(part.length > 0);
        const replaced = part.slice(0, -1) + alphabet[ch]!;
        // only a different text that decodes to the same bytes is a re-encoding
        fc.pre(replaced !== part && Buffer.from(replaced, 'base64url').equals(Buffer.from(part, 'base64url')));
        p[idx] = replaced;
        expectClosed(() => open(keys, ctx, p.join('.')));
      }),
    );
  });

  it('Property 3: a different workspaceId, purpose or label is rejected', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(sealed, ctxArb, ({ keys, ctx, plaintext, envelope }, other) => {
        fc.pre(!sameContext(ctx, other));
        expectClosed(() => open(keys, other, envelope));
        expect(open(keys, ctx, envelope)).toBe(plaintext);
      }),
    );
  });

  it('Property 3: changing exactly one context field is rejected, including a label gained or lost', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(sealed, noPipe, fc.constantFrom('purpose', 'workspaceId', 'label'), ({ keys, ctx, envelope }, s, field) => {
        const other: SealContext = { ...ctx };
        if (field === 'label') other.label = (ctx.label ?? '') + s;
        else other[field] = ctx[field] + s;
        expectClosed(() => open(keys, other, envelope));
      }),
    );
  });

  it('Property 3: a different master key is rejected', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(sealed, masterBytes, masterBytes, ({ ctx, envelope }, a, b) => {
        fc.pre(!a.equals(b));
        const sealedUnderA = seal(keysFrom(a), ctx, 'x');
        expectClosed(() => open(keysFrom(b), ctx, sealedUnderA));
        expectClosed(() => open(keysFrom(b), ctx, envelope.replace(/^v1\./, 'v1.')));
      }),
    );
  });

  it('Property 3: nonces never repeat across many seals', { timeout: TIMEOUT }, () => {
    const keys = keysFrom(randomBytes(32));
    const ctx: SealContext = { purpose: 'p', workspaceId: 'w' };
    const seen = new Set<string>();
    for (let i = 0; i < 20_000; i += 1) {
      const nonce = parts(seal(keys, ctx, 'same plaintext'))[1];
      expect(seen.has(nonce)).toBe(false);
      seen.add(nonce);
    }
    fc.assert(
      fc.property(keysArb, ctxArb, plaintextArb, (k, c, pt) => {
        const [a, b] = [seal(k, c, pt), seal(k, c, pt)];
        expect(a).not.toBe(b);
        expect(parts(a)[1]).not.toBe(parts(b)[1]);
      }),
    );
  });

  it('Property 3: workspace key verification accepts only the exact key', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(masterBytes, masterBytes, fc.string({ maxLength: 60 }), fc.string({ maxLength: 60 }), (a, b, s1, s2) => {
        const ka = keysFrom(a);
        const wk = newWorkspaceKey();
        const parsed = parseWorkspaceKey(wk.key);
        expect(parsed).toEqual({ id: wk.id, secret: wk.secret });
        const stored = hashWorkspaceKey(ka, wk.secret);
        expect(verifyWorkspaceKey(ka, wk.secret, stored)).toBe(true);
        // any other secret, a case change, a prefix or suffix, or the whole key text
        for (const bad of [s1, s2, wk.secret + s1, wk.secret.slice(0, -1), wk.secret.toUpperCase(), wk.key, wk.id, '']) {
          if (bad === wk.secret) continue;
          expect(verifyWorkspaceKey(ka, bad, stored)).toBe(false);
        }
        // a different master key
        if (!a.equals(b)) expect(verifyWorkspaceKey(keysFrom(b), wk.secret, stored)).toBe(false);
        // a damaged stored hash
        for (const badHash of ['', stored.slice(1), stored + 'A', stored.slice(0, -1) + (stored.endsWith('A') ? 'B' : 'A')]) {
          expect(verifyWorkspaceKey(ka, wk.secret, badHash)).toBe(false);
        }
      }),
    );
  });
});
