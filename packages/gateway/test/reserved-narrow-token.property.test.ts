import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Invitation } from '@uninvited/authority';
import { MAX_TOKEN_BYTES } from '../src/authority-check.js';
import { createHarness, NOW, OTHER_SESSION, SESSION } from './reserved-narrow-harness.js';
import type { Harness } from './reserved-narrow-harness.js';

const TOOLS = ['crypt__read_file', 'crypt__write_file', 'mail__send'] as const;
const PREFIXES = ['/case/42/', '/case/42/notes/', '/hr/'] as const;
const HOUR = 3_600_000;

const KINDS = [
  'missing',
  'empty',
  'garbage',
  'garbage-binary',
  'oversized',
  'oversized-valid',
  'other-root',
  'revoked',
  'revoked-narrowed',
  'expired',
  'expired-narrowed',
  'other-session',
  'other-session-narrowed',
] as const;
type Kind = (typeof KINDS)[number];

const scenarioArb = fc.record({
  kind: fc.constantFrom(...KINDS),
  tools: fc.subarray([...TOOLS], { minLength: 1 }),
  prefixes: fc.subarray([...PREFIXES], { minLength: 1 }),
  garbage: fc.stringMatching(/^[A-Za-z0-9_+/=-]{24,300}$/),
  binary: fc.string({ minLength: 24, maxLength: 200, unit: 'binary' }),
  extra: fc.integer({ min: 1, max: 64 }),
  blockPick: fc.nat(),
  // What the caller asks for. `echo` puts the token text inside the request itself.
  request: fc.constantFrom('narrow-tools', 'narrow-maxcalls', 'echo', 'junk'),
});

let h: Harness;
const seen = new Map<Kind, number>();

beforeAll(async () => {
  h = await createHarness();
}, 60_000);

afterAll(async () => {
  await h?.close();
});

describe('reserved narrow: valid invitation required', () => {
  it('control: a valid invitation does mint a child through the same harness', async () => {
    h.reset();
    const parent = h.authority.invite(h.keys.privateKey, {
      tools: ['crypt__read_file'],
      resourcePrefixes: ['/case/42/'],
      expiresAt: new Date(NOW.getTime() + HOUR),
      session: SESSION,
    });
    const text = h.authority.serialize(parent);
    h.deps.getToken = () => text;
    const res = await h.narrow({ tools: ['crypt__read_file'] });
    expect(res.isError).toBe(false);
    expect(h.calls.narrow).toBe(1);
  }, 30_000);

  // Feature: judge-ready, Property 2: In-band narrowing requires a valid invitation
  it('Property 2: in-band narrowing requires a valid invitation', async () => {
    const [baseline] = fc.sample(scenarioArb, { seed: 1, numRuns: 1 });
    if (baseline === undefined) throw new Error('expected one generated case');
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (s) => {
        h.reset();
        const a = h.authority;
        const base = (key = h.keys.privateKey, session: string | undefined = SESSION, auth = a): Invitation =>
          auth.invite(key, {
            tools: s.tools,
            resourcePrefixes: s.prefixes,
            expiresAt: new Date(NOW.getTime() + HOUR),
            ...(session === undefined ? {} : { session }),
          });

        let text: string | undefined;
        switch (s.kind as Kind) {
          case 'missing':
            text = undefined;
            break;
          case 'empty':
            text = '';
            break;
          case 'garbage':
            text = s.garbage;
            break;
          case 'garbage-binary':
            text = s.binary;
            break;
          case 'oversized':
            text = 'A'.repeat(MAX_TOKEN_BYTES + s.extra);
            break;
          case 'oversized-valid':
            text = a.serialize(base()) + 'A'.repeat(MAX_TOKEN_BYTES);
            break;
          case 'other-root':
            text = a.serialize(base(h.otherKeys.privateKey));
            break;
          case 'revoked':
          case 'revoked-narrowed': {
            let t = base();
            if (s.kind === 'revoked-narrowed') t = a.narrow(t, { tools: [s.tools[0] as string] });
            const id = t.revocationIds[s.blockPick % t.revocationIds.length] as string;
            await h.deps.revocationStore!.revoke(id);
            text = a.serialize(t);
            break;
          }
          case 'expired':
            // Minted by a clock two hours behind, so it is already past its expiry at NOW.
            text = a.serialize(
              h.pastAuthority.invite(h.keys.privateKey, {
                tools: s.tools,
                resourcePrefixes: s.prefixes,
                expiresAt: new Date(NOW.getTime() - HOUR),
                session: SESSION,
              }),
            );
            break;
          case 'expired-narrowed':
            text = a.serialize(h.pastAuthority.narrow(base(), { expiresAt: new Date(NOW.getTime() - HOUR) }));
            break;
          case 'other-session':
            text = a.serialize(base(h.keys.privateKey, OTHER_SESSION));
            break;
          case 'other-session-narrowed':
            text = a.serialize(a.narrow(base(), { session: OTHER_SESSION }));
            break;
        }
        seen.set(s.kind, (seen.get(s.kind) ?? 0) + 1);
        h.deps.getToken = () => text;

        const args: Record<string, unknown> =
          s.request === 'narrow-tools'
            ? { tools: [s.tools[0]] }
            : s.request === 'narrow-maxcalls'
              ? { maxCalls: 3 }
              : s.request === 'echo'
                ? { tools: [text ?? 'none'], resourcePrefixes: [text ?? 'none'], note: text ?? 'none' }
                : { unknown: text ?? 'none' };
        const res = await h.narrow(args);

        expect(res.isError, `kind ${s.kind} minted a child`).toBe(true);
        expect(h.calls.narrow, `kind ${s.kind} reached authority.narrow`).toBe(0);
        expect(h.calls.serialize, `kind ${s.kind} reached authority.serialize`).toBe(0);

        // Nothing observable carries the token text, whole or in a long piece.
        const out = [res.text, JSON.stringify(h.events), JSON.stringify(h.audits)];
        if (text !== undefined && text.length >= 24) {
          const pieces = [text, text.slice(0, 24), text.slice(-24)];
          for (const o of out) for (const piece of pieces) expect(o.includes(piece), `token text leaked (${s.kind})`).toBe(false);
        }
        expect(h.events.length).toBeGreaterThan(0);
        expect(h.events.every((e) => e.kind === 'call_denied')).toBe(true);
        expect(h.audits.every((e) => e.verdict === 'DENY')).toBe(true);
      }),
      { examples: KINDS.map((kind) => [{ ...baseline, kind }]) },
    );
    // Every rejection category must be covered.
    for (const k of KINDS) expect(seen.get(k) ?? 0, `kind ${k} never generated`).toBeGreaterThan(0);
  }, 300_000);
});
