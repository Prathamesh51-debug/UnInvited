import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuthority, loadRootPublicKey } from '@uninvited/authority';
import type { Authority, Invitation } from '@uninvited/authority';
import { runCli } from '../../src/cli.js';
import { createInvitationService } from '../../src/console/local/invitations.js';
import type { InvitationService } from '../../src/console/local/invitations.js';
import type { CreateInvitation, NarrowInvitation } from '../../src/console/types.js';
import { createFileRevocationStore } from '../../src/revocation-store.js';

const NOW = new Date('2026-12-01T12:00:00Z');
const TOOLS = ['crypt__read_file', 'crypt__write_file', 'mail__send'] as const;
const PREFIXES = ['/case/42/', '/case/42/notes/', '/hr/'] as const;
const RESOURCES = [
  '/case/42/a.md',
  '/case/42/notes/n.md',
  '/case/420/x',
  '/hr/salaries.csv',
  '/case/42/../../hr/x',
  '/case/42/%2e%2e/hr/x',
  '/case/42',
  'relative/path',
] as const;
const ARG_NAMES = ['mode', 'file'] as const;
const ARG_VALUES = ['ro', 'rw', 'a.md', 'b.txt'] as const;
const SUFFIXES = ['.md', '.txt'] as const;
const EXPIRES = ['30m', '1h', '2d'] as const;
const SESSIONS = ['session-one', 'session-two'] as const;

let root: string;
let keyDir: string;
let authority: Authority;
let service: InvitationService;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'uninvited-console-prop-'));
  keyDir = path.join(root, 'keys');
  authority = await createAuthority({ now: () => NOW });
  service = createInvitationService({
    authority,
    keyDir,
    registryDir: path.join(root, 'console'),
    revocationStore: createFileRevocationStore(path.join(root, 'rev')),
    now: () => NOW,
  });
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

type ArgRule = { arg: string; oneOf?: string[]; suffix?: string };

const argRulesArb: fc.Arbitrary<ArgRule[]> = fc
  .subarray([...ARG_NAMES])
  .chain((names) =>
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
    return `${f(a)}-${f(b)}`;
  });

/** Budget fields are inert for authorize but must be accepted identically by both paths. */
const budgetArb = fc.oneof(
  fc.constant({}),
  fc.record({ maxCalls: fc.integer({ min: 1, max: 50 }) }),
  fc.constant({ once: true }),
);

const createArb: fc.Arbitrary<CreateInvitation> = fc
  .record(
    {
      tools: fc.uniqueArray(fc.constantFrom(...TOOLS), { minLength: 1, maxLength: 3 }),
      prefixes: fc.uniqueArray(fc.constantFrom(...PREFIXES), { minLength: 1, maxLength: 3 }),
      expires: fc.constantFrom(...EXPIRES),
      args: argRulesArb,
      window: windowArb,
      session: fc.constantFrom(...SESSIONS),
      budget: budgetArb,
    },
    { requiredKeys: ['tools', 'prefixes', 'expires'] },
  )
  .map(({ budget, ...r }) => ({
    label: 'generated',
    ...r,
    ...(budget ?? {}),
  }));

const narrowArb = fc
  .record(
    {
      tools: fc.uniqueArray(fc.constantFrom(...TOOLS), { minLength: 1, maxLength: 3 }),
      prefixes: fc.uniqueArray(fc.constantFrom(...PREFIXES), { minLength: 1, maxLength: 3 }),
      expires: fc.constantFrom(...EXPIRES),
      args: argRulesArb,
      window: windowArb,
      session: fc.constantFrom(...SESSIONS),
      budget: budgetArb,
    },
    { requiredKeys: [] },
  )
  .filter((r) => Object.keys(r).some((k) => k !== 'budget' && (r as Record<string, unknown>)[k] !== undefined) ||
    (r.budget !== undefined && Object.keys(r.budget).length > 0))
  .map(({ budget, ...r }) => ({ ...r, ...(budget ?? {}) }));

const callArb = fc.record(
  {
    tool: fc.constantFrom(...TOOLS),
    resource: fc.constantFrom(...RESOURCES),
    argValues: fc.dictionary(fc.constantFrom(...ARG_NAMES), fc.constantFrom(...ARG_VALUES, 'zzz')),
    minutes: fc.integer({ min: -10, max: 3000 }),
    session: fc.constantFrom(...SESSIONS),
  },
  { requiredKeys: ['tool', 'resource', 'minutes'] },
);
type Call = { tool: string; resource: string; argValues?: Record<string, string>; minutes: number; session?: string };

function decide(token: Invitation, call: Call) {
  const sep = call.tool.indexOf('__');
  const r = authority.authorize(token, {
    server: call.tool.slice(0, sep),
    tool: call.tool.slice(sep + 2),
    resource: call.resource,
    now: new Date(NOW.getTime() + call.minutes * 60_000),
    ...(call.argValues === undefined ? {} : { argValues: call.argValues as Record<string, string> }),
    ...(call.session === undefined ? {} : { session: call.session }),
  });
  return { verdict: r.verdict, reason: r.reason, blocks: r.blocks };
}

function cliArgs(i: CreateInvitation): string[] {
  const a = ['invite', '--tools', i.tools.join(','), '--expires', i.expires, '--key-dir', keyDir];
  for (const p of i.prefixes) a.push('--prefix', p);
  if (i.session !== undefined) a.push('--session', i.session);
  for (const rule of i.args ?? []) {
    for (const v of rule.oneOf ?? []) a.push('--arg', `${rule.arg}=${v}`);
    if (rule.suffix !== undefined) a.push('--arg-suffix', `${rule.arg}=${rule.suffix}`);
  }
  if (i.window !== undefined) a.push('--window', i.window);
  if (i.maxCalls !== undefined) a.push('--max-calls', String(i.maxCalls));
  if (i.once === true) a.push('--once');
  return a;
}

async function cliInvite(i: CreateInvitation): Promise<string> {
  let out = '';
  let err = '';
  const code = await runCli(cliArgs(i), { stdout: (s) => (out += s), stderr: (s) => (err += s) }, { authority, keyDir, now: () => NOW });
  expect({ code, err }).toEqual({ code: 0, err: '' });
  return out.trim();
}

describe('console invitations (Property 3)', () => {
  // Feature: local-console, Property 3: Console invitations equal CLI invitations and only narrow
  it('Property 3: console invitations equal CLI invitations and only narrow', { timeout: 300_000 }, async () => {
    // Make sure the shared root key exists before any comparison.
    await service.create({ label: 'seed', tools: ['a__b'], prefixes: ['/seed/'], expires: '1h' });
    const publicKey = await loadRootPublicKey(authority.biscuit, keyDir);

    await fc.assert(
      fc.asyncProperty(
        createArb,
        fc.array(narrowArb, { minLength: 0, maxLength: 3 }),
        fc.array(callArb, { minLength: 1, maxLength: 6 }),
        async (input, narrows, calls) => {
          const consoleRoot = await service.create(input);
          const cliToken = authority.parse(await cliInvite(input), publicKey);
          const consoleToken = authority.parse(consoleRoot.token, publicKey);

          // Same decisions as the CLI invitation, for every generated call.
          for (const call of calls) {
            expect(decide(consoleToken, call as Call)).toEqual(decide(cliToken, call as Call));
          }

          // Narrowing chain: whatever the child allows, its parent allows.
          let parent = consoleRoot;
          let parentToken = consoleToken;
          for (const n of narrows) {
            const narrowInput: NarrowInvitation = { label: 'child', parentId: parent.view.id, token: parent.token, ...n };
            const child = await service.narrow(narrowInput);
            const childToken = authority.parse(child.token, publicKey);
            for (const call of calls) {
              const c = decide(childToken, call as Call);
              if (c.verdict === 'ALLOW') expect(decide(parentToken, call as Call).verdict).toBe('ALLOW');
            }
            parent = child;
            parentToken = childToken;
          }
        },
      ),
    );
  });
});
