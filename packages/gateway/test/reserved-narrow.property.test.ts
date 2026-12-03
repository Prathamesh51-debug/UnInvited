import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Invitation, NarrowSpec } from '@uninvited/authority';
import { createHarness, NOW, OTHER_SESSION, SESSION } from './reserved-narrow-harness.js';
import type { Harness } from './reserved-narrow-harness.js';

const TOOLS = ['crypt__read_file', 'crypt__write_file', 'mail__send'] as const;
const PREFIXES = ['/case/42/', '/case/42/notes/', '/hr/'] as const;
const RESOURCES = [
  '/case/42/a.md',
  '/case/42/notes/n.md',
  '/case/420/x',
  '/hr/salaries.csv',
  '/case/42/../../hr/x',
  '/case/42/%2e%2e/hr/x',
  '/case/42/%2F..%2F..%2Fhr/x',
  '/case/42/%252F/x',
  '/case/42\\..\\hr\\x',
  '/case/42/\u0000/x',
  '/case/42',
  'relative/path',
] as const;
const ARG_NAMES = ['mode', 'file'] as const;
const ARG_VALUES = ['ro', 'rw', 'a.md', 'b.txt', 'A.MD'] as const;
const SUFFIXES = ['.md', '.txt'] as const;
const EXPIRES = ['30m', '1h', '2d'] as const;
const MINUTE = 60_000;

type ArgRule = { arg: string; oneOf?: string[]; suffix?: string };

const argRulesArb: fc.Arbitrary<ArgRule[]> = fc.subarray([...ARG_NAMES], { minLength: 1 }).chain((names) =>
  fc.tuple(
    ...names.map((arg) =>
      fc
        .record(
          {
            oneOf: fc.uniqueArray(fc.constantFrom(...ARG_VALUES), { minLength: 1, maxLength: 3 }),
            suffix: fc.constantFrom(...SUFFIXES),
          },
          { requiredKeys: [] },
        )
        .filter((r) => r.oneOf !== undefined || r.suffix !== undefined)
        .map((r): ArgRule => ({ arg, ...r })),
    ),
  ),
);

const windowArb = fc
  .tuple(fc.integer({ min: 0, max: 1439 }), fc.integer({ min: 0, max: 1439 }))
  .filter(([a, b]) => a !== b)
  .map(([a, b]) => {
    const f = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    return { text: `${f(a)}-${f(b)}`, spec: { startMinute: a, endMinute: b } };
  });

/** A parent invitation: invite (tools, prefixes, expiry) plus an optional first narrowing block. */
const parentArb = fc.record({
  tools: fc.subarray([...TOOLS], { minLength: 1 }),
  prefixes: fc.subarray([...PREFIXES], { minLength: 1 }),
  expiryMin: fc.integer({ min: 30, max: 180 }),
  argRules: fc.option(argRulesArb, { nil: undefined }),
  window: fc.option(windowArb, { nil: undefined }),
  maxCalls: fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }),
});

/** A narrow request, built from a wider vocabulary than any parent so it can try to widen. */
const requestFields = {
  tools: fc.subarray([...TOOLS, 'crypt__delete_file'], { minLength: 1 }),
  resourcePrefixes: fc.subarray([...PREFIXES, '/', '/case/'], { minLength: 1 }),
  argConstraints: argRulesArb,
  window: windowArb.map((w) => w.text),
  expires: fc.constantFrom(...EXPIRES),
  maxCalls: fc.integer({ min: 1, max: 100 }),
  once: fc.boolean(),
};
// One or two fields per request, so a minted child is not always so narrow that nothing passes it.
const requestArb: fc.Arbitrary<Record<string, unknown>> = fc
  .subarray(Object.keys(requestFields) as (keyof typeof requestFields)[], { minLength: 1, maxLength: 2 })
  .chain((keys) => fc.record(Object.fromEntries(keys.map((k) => [k, requestFields[k]]))));

type ParentSpec = typeof parentArb extends fc.Arbitrary<infer T> ? T : never;

/** Requests biased toward the parent's own scope (so child ALLOW happens), plus hostile ones. */
const authzArb = (p: ParentSpec) =>
  fc.record({
    tool: fc.constantFrom(...p.tools, ...p.tools, ...TOOLS, 'crypt__delete_file'),
    resource: fc.constantFrom(
      ...p.prefixes.flatMap((x) => [`${x}a.md`, `${x}b.txt`]),
      ...p.prefixes.map((x) => `${x}a.md`),
      ...RESOURCES,
    ),
    offsetMin: fc.integer({ min: 0, max: p.expiryMin + 90 }),
    session: fc.constantFrom(SESSION, SESSION, SESSION, OTHER_SESSION, undefined),
    argValues: fc.option(
      fc.record({ mode: fc.constantFrom(...ARG_VALUES), file: fc.constantFrom(...ARG_VALUES, 'x.MD') }, { requiredKeys: [] }),
      { nil: undefined, freq: 8 },
    ),
  });

const scenarioArb = parentArb.chain((p) =>
  fc.tuple(
    fc.constant(p),
    fc.array(requestArb, { minLength: 1, maxLength: 3 }),
    fc.array(authzArb(p), { minLength: 6, maxLength: 16 }),
  ),
);

let h: Harness;
const stats = { childAllow: 0, childDeny: 0, minted: 0, refused: 0, budgetRuns: 0 };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);

afterAll(async () => {
  await h?.close();
});

describe('reserved narrow: no widening', () => {
  // Feature: judge-ready, Property 1: In-band narrowing never widens
  it('Property 1: in-band narrowing never widens', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ([p, requests, authzs]) => {
        h.reset();
        const a = h.authority;
        let parent: Invitation = a.invite(h.keys.privateKey, {
          tools: p.tools,
          resourcePrefixes: p.prefixes,
          expiresAt: new Date(NOW.getTime() + p.expiryMin * MINUTE),
          session: SESSION,
        });
        const first: NarrowSpec = {
          ...(p.argRules === undefined ? {} : { argConstraints: p.argRules }),
          ...(p.window === undefined ? {} : { window: p.window.spec }),
          ...(p.maxCalls === undefined ? {} : { maxCalls: p.maxCalls }),
        };
        if (Object.keys(first).length > 0) parent = a.narrow(parent, first);
        const parentText = a.serialize(parent);
        h.deps.getToken = () => parentText;
        if (p.maxCalls !== undefined) stats.budgetRuns++;

        let ok = 0;
        for (const req of requests) {
          const exhausted = p.maxCalls !== undefined && ok >= p.maxCalls;
          const res = await h.narrow(req);
          if (exhausted) expect(res.isError, 'a spent parent budget must deny the narrow call').toBe(true);
          if (res.isError) {
            stats.refused++;
            expect(res.text).not.toContain(parentText);
          } else {
            ok++;
            stats.minted++;
            const child = a.parse(res.text, h.keys.publicKey);
            expect(child.blocks).toBe(parent.blocks + 1);
            for (const z of authzs) {
              const [server, tool] = z.tool.split('__') as [string, string];
              const request = {
                server,
                tool,
                resource: z.resource,
                now: new Date(NOW.getTime() + z.offsetMin * MINUTE),
                ...(z.session === undefined ? {} : { session: z.session }),
                ...(z.argValues === undefined ? {} : { argValues: z.argValues as Record<string, string> }),
              };
              const c = a.authorize(child, request);
              if (c.verdict === 'ALLOW') {
                stats.childAllow++;
                const pr = a.authorize(parent, request);
                expect(pr.verdict, `child allowed ${JSON.stringify(request)} but parent did not (${pr.reason})`).toBe('ALLOW');
              } else {
                stats.childDeny++;
              }
            }
          }
          // Budgets are charged on the parent: once per minted child, never on a refusal.
          if (p.maxCalls !== undefined) {
            expect(await h.deps.usageStore!.peek(parent.revocationId)).toBe(ok);
            expect(ok).toBeLessThanOrEqual(p.maxCalls);
          }
        }
      }),
      {
        examples: [[[
          {
            tools: ['crypt__read_file'],
            prefixes: ['/case/42/'],
            expiryMin: 90,
            argRules: undefined,
            window: undefined,
            maxCalls: 2,
          },
          [{ tools: ['crypt__read_file'] }, { tools: ['crypt__write_file'] }],
          ([SESSION, OTHER_SESSION] as const).map((session) => ({
            tool: 'crypt__read_file' as const,
            resource: '/case/42/a.md',
            offsetMin: 1,
            session,
            argValues: undefined,
          })),
        ]]],
      },
    );
    // Check both outcomes independently of the random sample.
    expect(stats.minted).toBeGreaterThan(0);
    expect(stats.refused).toBeGreaterThan(0);
    expect(stats.childAllow).toBeGreaterThan(0);
    expect(stats.childDeny).toBeGreaterThan(0);
    expect(stats.budgetRuns).toBeGreaterThan(0);
  }, 300_000);
});
