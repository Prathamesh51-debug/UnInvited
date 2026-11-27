import { randomBytes } from 'node:crypto';
import { createAuthority, generateRootKey, rootKeyFromText } from '@uninvited/authority';
import type { Authority, AuthorizeResult, Invitation } from '@uninvited/authority';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { createInvitationService } from '../../src/console/local/invitations.js';
import type { InvitationService } from '../../src/console/local/invitations.js';
import type { KeyPort, RegistryPort } from '../../src/console/local/ports.js';
import { ConsoleError } from '../../src/console/types.js';
import type { CreateInvitation, CreatedInvitation, NarrowInvitation } from '../../src/console/types.js';
import { createMemoryRevocationStore } from '../../src/revocation-store.js';
import { createHostedBackend, createHostedWorkspace } from '../../src/hosted/backend.js';
import type { HostedBackend } from '../../src/hosted/backend.js';
import { deriveSubkeys, open } from '../../src/hosted/crypto.js';
import { createMemoryWorkspaceStore } from '../../src/hosted/memory-store.js';

// Feature: hosted-mode, Property 4: Hosted invitations equal local invitations and only narrow
// The hosted backend and the local invitation service, given the same inputs, decide every generated
// call the same way (tokens are compared by decision, never by bytes), and in a narrowing chain a
// child that allows a call implies each ancestor allows it.

const NOW = new Date('2026-12-01T12:00:00Z');

const TOOLS = ['crypt__read_file', 'crypt__write_file', 'mail__send'] as const;
const PREFIXES = ['/case/42/', '/case/42/notes/', '/case/42', '/hr/'] as const;
const RESOURCES = [
  '/case/42/a.md',
  '/case/42/notes/n.md',
  '/case/42',
  '/case/420/x',
  '/hr/salaries.csv',
  '/case/42/../../hr/x',
  '/case/42/./a.md',
  '/case/42/%2e%2e/hr/x',
  '/case/42/%2F..%2Fhr/x',
  '/case/42/%252F..%252Fhr/x',
  '/case/42/%5C..%5Chr/x',
  '/case/42\\..\\hr\\x',
  '/case/42/\u0000x',
  '/case/42/\u0001/a.md',
  '/case/42/. /x',
  '/case/42//a.md',
  'relative/path',
  '',
] as const;
const ARG_NAMES = ['mode', 'file'] as const;
const ARG_VALUES = ['ro', 'rw', 'a.md', 'b.TXT', 'zzz'] as const;
const SUFFIXES = ['.md', '.txt'] as const;
const EXPIRES = ['30m', '1h', '2d'] as const;

let authority: Authority;
let backend: HostedBackend;
let local: InvitationService;
let session: string;
let hostedPublic: ReturnType<typeof rootKeyFromText>['publicKey'];
let localPublic: ReturnType<typeof rootKeyFromText>['publicKey'];

beforeAll(async () => {
  authority = await createAuthority({});

  // Hosted side: a real workspace in the memory store; its root key is sealed under a random master key.
  const keys = deriveSubkeys(randomBytes(32).toString('base64'));
  const store = createMemoryWorkspaceStore();
  const ws = await createHostedWorkspace({ store, keys, authority, cap: 10, now: () => NOW });
  if (ws === undefined) throw new Error('workspace cap reached');
  const record = (await store.find(ws.id))!;
  session = record.session;
  hostedPublic = rootKeyFromText(authority.biscuit, open(keys, { purpose: 'rootkey', workspaceId: ws.id }, record.sealedRootKey)).publicKey;
  backend = createHostedBackend({
    store,
    workspaceId: ws.id,
    keys,
    authority,
    publicBaseUrl: 'https://uninvited.example.com',
    ephemeral: true,
    quotas: { invitations: 1_000_000 },
    now: () => NOW,
  });

  // Local side: the same service LocalBackend uses, over an in-memory key and registry.
  const root = generateRootKey(authority.biscuit);
  localPublic = root.publicKey;
  const keyPort: KeyPort = { privateKey: async () => root.privateKey, publicKey: async () => root.publicKey };
  let registryText: string | undefined;
  const registry: RegistryPort = {
    readRegistry: async () => registryText,
    writeRegistry: async (t) => {
      registryText = t;
    },
    readTokens: async () => undefined,
    writeTokens: async () => undefined,
  };
  local = createInvitationService({ authority, key: keyPort, registry, revocationStore: createMemoryRevocationStore(), now: () => NOW });
});

// ---- arbitraries -----------------------------------------------------------------------

type ArgRule = { arg: string; oneOf?: string[]; suffix?: string };

const argRulesArb: fc.Arbitrary<ArgRule[]> = fc.subarray([...ARG_NAMES]).chain((names) =>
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

/** At most one budget form: `maxCalls` and `once` together are rejected by both backends. */
const budgetArb: fc.Arbitrary<{ maxCalls?: number; once?: boolean }> = fc.oneof(
  fc.constant({}),
  fc.integer({ min: 1, max: 50 }).map((maxCalls) => ({ maxCalls })),
  fc.constant({ once: true }),
);

const toolsArb = fc.uniqueArray(fc.constantFrom(...TOOLS), { minLength: 1, maxLength: 3 });
const prefixesArb = fc.uniqueArray(fc.constantFrom(...PREFIXES), { minLength: 1, maxLength: 3 });

const createArb: fc.Arbitrary<CreateInvitation> = fc
  .record(
    {
      tools: toolsArb,
      prefixes: prefixesArb,
      expires: fc.constantFrom(...EXPIRES),
      args: argRulesArb,
      window: windowArb,
      budget: budgetArb,
      bindSession: fc.boolean(),
    },
    { requiredKeys: ['tools', 'prefixes', 'expires'] },
  )
  .map(({ budget, bindSession, ...r }) => ({
    label: 'generated',
    ...r,
    ...budget,
    ...(bindSession === true ? { session } : {}),
  }));

type NarrowFields = Omit<NarrowInvitation, 'parentId' | 'token' | 'label'>;

const narrowArb: fc.Arbitrary<NarrowFields> = fc
  .record(
    {
      tools: toolsArb,
      prefixes: prefixesArb,
      expires: fc.constantFrom(...EXPIRES),
      args: argRulesArb,
      window: windowArb,
      budget: budgetArb,
      bindSession: fc.boolean(),
    },
    { requiredKeys: [] },
  )
  .map(({ budget, bindSession, ...r }) => ({
    ...r,
    ...budget,
    ...(bindSession === true ? { session } : {}),
  }));

type Call = { tool: string; resource: string; argValues?: Record<string, string>; minutes: number; withSession: boolean };

const callArb: fc.Arbitrary<Call> = fc.record(
  {
    tool: fc.constantFrom(...TOOLS),
    resource: fc.constantFrom(...RESOURCES),
    argValues: fc.dictionary(fc.constantFrom(...ARG_NAMES), fc.constantFrom(...ARG_VALUES)),
    minutes: fc.integer({ min: -10, max: 3000 }),
    withSession: fc.boolean(),
  },
  { requiredKeys: ['tool', 'resource', 'minutes', 'withSession'] },
);

function decide(token: Invitation, call: Call): AuthorizeResult {
  const sep = call.tool.indexOf('__');
  return authority.authorize(token, {
    server: call.tool.slice(0, sep),
    tool: call.tool.slice(sep + 2),
    resource: call.resource,
    now: new Date(NOW.getTime() + call.minutes * 60_000),
    ...(call.argValues === undefined ? {} : { argValues: call.argValues }),
    ...(call.withSession ? { session } : {}),
  });
}

/** Either the created invitation or the closed console error code the backend refused it with. */
async function attempt(fn: () => Promise<CreatedInvitation>): Promise<{ created: CreatedInvitation } | { code: string }> {
  try {
    return { created: await fn() };
  } catch (e) {
    if (e instanceof ConsoleError) return { code: e.code };
    throw e;
  }
}

// ---- property --------------------------------------------------------------------------

describe('hosted invitations', () => {
  it(
    'Property 4: hosted invitations equal local invitations and only narrow',
    { timeout: 600_000 },
    async () => {
      await fc.assert(
        fc.asyncProperty(
          createArb,
          fc.array(narrowArb, { maxLength: 3 }),
          fc.array(callArb, { minLength: 1, maxLength: 6 }),
          async (spec, narrows, calls) => {
            const h = await attempt(() => backend.createInvitation(spec));
            const l = await attempt(() => local.create(spec));
            if ('code' in h || 'code' in l) {
              // Both refuse with the same closed code, or neither refuses.
              expect(h).toHaveProperty('code', 'code' in l ? l.code : undefined);
              return;
            }

            let hostedChain: Invitation[] = [authority.parse(h.created.token, hostedPublic)];
            let localChain: Invitation[] = [authority.parse(l.created.token, localPublic)];
            let hostedLast = h.created;
            let localLast = l.created;

            const compare = (): void => {
              for (const call of calls) {
                const hostedDecision = decide(hostedChain.at(-1)!, call);
                const localDecision = decide(localChain.at(-1)!, call);
                expect({ verdict: hostedDecision.verdict, reason: hostedDecision.reason }).toEqual({
                  verdict: localDecision.verdict,
                  reason: localDecision.reason,
                });
                // Only narrowing: a child that allows the call means every ancestor allows it.
                if (hostedDecision.verdict === 'ALLOW') {
                  for (const ancestor of hostedChain.slice(0, -1)) expect(decide(ancestor, call).verdict).toBe('ALLOW');
                  for (const ancestor of localChain.slice(0, -1)) expect(decide(ancestor, call).verdict).toBe('ALLOW');
                }
              }
            };
            compare();

            for (const narrow of narrows) {
              const hn = await attempt(() =>
                backend.narrowInvitation({ ...narrow, parentId: hostedLast.view.id, token: hostedLast.token, label: 'narrowed' }),
              );
              const ln = await attempt(() =>
                local.narrow({ ...narrow, parentId: localLast.view.id, token: localLast.token, label: 'narrowed' }),
              );
              if ('code' in hn || 'code' in ln) {
                expect(hn).toHaveProperty('code', 'code' in ln ? ln.code : undefined);
                return;
              }
              hostedLast = hn.created;
              localLast = ln.created;
              hostedChain = [...hostedChain, authority.parse(hn.created.token, hostedPublic)];
              localChain = [...localChain, authority.parse(ln.created.token, localPublic)];
              compare();
            }
          },
        ),
      );
    },
  );
});
