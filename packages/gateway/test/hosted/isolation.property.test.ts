import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createMemoryWorkspaceStore } from '../../src/hosted/memory-store.js';
import { createSqliteWorkspaceStore } from '../../src/hosted/sqlite-store.js';
import type { NewWorkspace, RegistryRow, StoredConfig, WorkspaceStore } from '../../src/hosted/store.js';
import type { WebhookDefinition } from '../../src/webhooks/types.js';

const AUDIT_ROWS = 3;
// Mirrors the store's shared rule: the id part of a `uiw1.<id>.<secret>` workspace key (base64url).
const ID_OK = /^[A-Za-z0-9_-]{1,64}$/;
const REVOCATION_ID = /^[^\s\p{Cc}]+$/u;
const TIMEOUT_MS = 180_000;

// Hostile strings: SQL, LIKE wildcards, path traversal, case twins, prefixes, empty, prototype names.
const HOSTILE = [
  "a'; DROP TABLE workspaces; --",
  "a' OR '1'='1",
  '%',
  '_',
  'a%',
  '*',
  '../b',
  'A',
  'a',
  '',
  ' ',
  'constructor',
  'toString',
  '\u202e',
  'k\n',
];

const NUL_STRINGS = ['a\u0000b', 'a\u0000', '\u0000'];
const HOSTILE_PLAIN = HOSTILE.filter((s) => !s.includes('\u0000'));

/** Any NUL at any depth of a stored value (string, array element, or object key/value). */
function hasNul(value: unknown): boolean {
  if (typeof value === 'string') return value.includes('\u0000');
  if (Array.isArray(value)) return value.some(hasNul);
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).some(([k, v]) => k.includes('\u0000') || hasNul(v));
  }
  return false;
}

const mkText = (extra: readonly string[]) =>
  fc.oneof(fc.constantFrom(...HOSTILE_PLAIN, ...extra), fc.string({ unit: 'grapheme', maxLength: 8 }));
const textArb = mkText([]);
const nulTextArb = mkText(NUL_STRINGS);

// Workspace ids: mostly the base64url shape `newWorkspaceKey()` produces, with a sprinkling of
// hostile shapes (including NUL) whose create the model must predict as rejected.
const BAD_IDS_PLAIN = ['', 'a b', 'a/b', '../b', "a'; DROP TABLE workspaces; --", 'x'.repeat(65)];
const BAD_IDS_NUL = [...NUL_STRINGS, 'a b', "a'; DROP TABLE workspaces; --"];
const idPoolArb = (nul: boolean) =>
  fc.oneof(
    { weight: 8, arbitrary: fc.stringMatching(/^[A-Za-z0-9_-]{2,12}$/) },
    { weight: 1, arbitrary: fc.constantFrom(...(nul ? BAD_IDS_NUL : BAD_IDS_PLAIN)) },
  );
const idsArb = fc.uniqueArray(idPoolArb(false), { minLength: 2, maxLength: 4 });
const nulIdsArb = fc.uniqueArray(idPoolArb(true), { minLength: 2, maxLength: 4 });

const mkConfig = (t: fc.Arbitrary<string>): fc.Arbitrary<StoredConfig> =>
  fc.record({
    servers: fc.array(
      fc.record({
        alias: t,
        url: t,
        headers: fc.dictionary(fc.constantFrom('h1', 'h2', 'H1'), t, { maxKeys: 2 }),
      }),
      { maxLength: 2 },
    ),
    resources: fc.dictionary(
      fc.constantFrom('s1', 's2', 'S1'),
      fc.dictionary(fc.constantFrom('t1', 't2'), fc.record({ arg: t }), { maxKeys: 2 }),
      { maxKeys: 2 },
    ),
  });

const mkRow = (t: fc.Arbitrary<string>): fc.Arbitrary<RegistryRow> =>
  fc.record({
    id: fc.constantFrom('r1', 'r2', 'r3', "r'--"),
    label: t,
    createdAtMs: fc.nat(100),
    expiresAtMs: fc.nat(100),
    tools: fc.array(t, { maxLength: 2 }),
    prefixes: fc.array(t, { maxLength: 2 }),
    rules: fc.constant({ args: [] }),
    revocationIds: fc.array(t, { maxLength: 2 }),
  }) as fc.Arbitrary<RegistryRow>;

const mkKeys = (t: fc.Arbitrary<string>, nul: boolean) =>
  fc.oneof(
    {
      weight: 4,
      arbitrary: fc.constantFrom('k', 'K', 'k1', "k'--", '%', '_', 'a', 'k\n', ...(nul ? ['k\u0000', 'a\u0000b'] : [])),
    },
    { weight: 1, arbitrary: t },
  );

type Op =
  | { t: 'create'; w: number; cap: number; now: number; tag: string }
  | { t: 'touch'; w: number; now: number }
  | { t: 'setKeyHash'; w: number; v: string }
  | { t: 'setDemo'; w: number; v: boolean }
  | { t: 'cfgSave'; w: number; c: StoredConfig }
  | { t: 'lockWrite'; w: number; v: string }
  | { t: 'regPut'; w: number; r: RegistryRow }
  | { t: 'uInc' | 'uRel' | 'uReset' | 'revoke'; w: number; k: string }
  | { t: 'audit'; w: number; line: string }
  | { t: 'whPut'; w: number; d: WebhookDefinition }
  | { t: 'whRemove'; w: number; id: string }
  | { t: 'delete'; w: number }
  | { t: 'expire'; before: number };

const whIdArb = fc.constantFrom('wa', 'wb', 'wc', '', 'w\u0000');
const whDefArb = (t: fc.Arbitrary<string>): fc.Arbitrary<WebhookDefinition> =>
  fc.record({
    id: whIdArb,
    url: t,
    format: fc.constantFrom('generic' as const, 'slack' as const, 'discord' as const),
    subscribedTypes: fc.subarray(['tool_changed', 'call_denied'] as const),
    secretSealed: t,
    createdAtMs: fc.nat(100),
  });
const wArb = fc.nat(4); // index into ids; values >= ids.length map to a never-created ghost id
const mkOps = (t: fc.Arbitrary<string>, cfg: fc.Arbitrary<StoredConfig>, row: fc.Arbitrary<RegistryRow>, keys: fc.Arbitrary<string>): fc.Arbitrary<Op> =>
  fc.oneof(
    { weight: 3, arbitrary: fc.record({ t: fc.constant('create' as const), w: wArb, cap: fc.integer({ min: 1, max: 5 }), now: fc.nat(20), tag: t }) },
    { weight: 2, arbitrary: fc.record({ t: fc.constant('touch' as const), w: wArb, now: fc.nat(30) }) },
    { weight: 1, arbitrary: fc.record({ t: fc.constant('setKeyHash' as const), w: wArb, v: t }) },
    { weight: 1, arbitrary: fc.record({ t: fc.constant('setDemo' as const), w: wArb, v: fc.boolean() }) },
    { weight: 2, arbitrary: fc.record({ t: fc.constant('cfgSave' as const), w: wArb, c: cfg }) },
    { weight: 2, arbitrary: fc.record({ t: fc.constant('lockWrite' as const), w: wArb, v: t }) },
    { weight: 2, arbitrary: fc.record({ t: fc.constant('regPut' as const), w: wArb, r: row }) },
    { weight: 4, arbitrary: fc.record({ t: fc.constantFrom('uInc' as const, 'uRel' as const, 'uReset' as const, 'revoke' as const), w: wArb, k: keys }) },
    { weight: 3, arbitrary: fc.record({ t: fc.constant('audit' as const), w: wArb, line: t }) },
    { weight: 3, arbitrary: fc.record({ t: fc.constant('whPut' as const), w: wArb, d: whDefArb(t) }) },
    { weight: 1, arbitrary: fc.record({ t: fc.constant('whRemove' as const), w: wArb, id: whIdArb }) },
    { weight: 1, arbitrary: fc.record({ t: fc.constant('delete' as const), w: wArb }) },
    { weight: 1, arbitrary: fc.record({ t: fc.constant('expire' as const), before: fc.nat(30) }) },
  );
const opArb = mkOps(textArb, mkConfig(textArb), mkRow(textArb), mkKeys(textArb, false));
const nulOpArb = mkOps(nulTextArb, mkConfig(nulTextArb), mkRow(nulTextArb), mkKeys(nulTextArb, true));

/** Model of ONE workspace. Each workspace gets its own instance; an operation only ever reaches one. */
interface Model {
  rec: NewWorkspace;
  lastSeenMs: number;
  demoChanged: boolean;
  config: StoredConfig;
  lock: string | undefined;
  registry: Map<string, RegistryRow>;
  usage: Map<string, number>;
  revoked: Set<string>;
  audit: string[];
  webhooks: Map<string, WebhookDefinition>;
}

type Result = { ok: unknown } | { err: true };
const gone: Result = { err: true };

function newRecord(id: string, now: number, tag: string): NewWorkspace {
  return { id, keyHash: `h:${tag}`, sealedRootKey: `s:${tag}`, rootPublic: `p:${tag}`, session: `x:${tag}`, createdAtMs: now };
}

async function attempt(fn: () => Promise<unknown>): Promise<Result> {
  try {
    return { ok: (await fn()) ?? null };
  } catch {
    return { err: true };
  }
}

/** Everything observable about every workspace, through the real store. */
async function observe(store: WorkspaceStore, ids: string[], keys: Set<string>): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const id of ids) {
    const d = store.scope(id);
    const rec = await store.find(id);
    const usage: Record<string, Result> = {};
    const revoked: Record<string, Result> = {};
    for (const k of keys) {
      usage[k] = await attempt(() => d.usage.peek(k));
      revoked[k] = await attempt(() => d.revocations.isRevoked(k));
    }
    out[id] = {
      rec: rec ?? null,
      config: await attempt(() => d.config.load()),
      lock: await attempt(() => d.lock.read()),
      registry: await attempt(() => d.registry.list()),
      audit: await attempt(() => d.audit.recent(1000)),
      webhooks: await attempt(() => d.webhooks.list()),
      usage,
      revoked,
    };
  }
  return out;
}

function expected(models: Map<string, Model>, ids: string[], keys: Set<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const id of ids) {
    const m = models.get(id);
    if (m === undefined) {
      const usage: Record<string, Result> = {};
      for (const k of keys) usage[k] = gone;
      out[id] = { rec: null, config: gone, lock: gone, registry: gone, audit: gone, webhooks: gone, usage, revoked: { ...usage } };
      continue;
    }
    const usage: Record<string, Result> = {};
    const revoked: Record<string, Result> = {};
    for (const k of keys) {
      // A NUL key is rejected by every usage and revocation read, exactly like the writes.
      usage[k] = k.includes('\u0000') ? gone : { ok: m.usage.get(k) ?? 0 };
      revoked[k] = k.includes('\u0000') ? gone : { ok: m.revoked.has(k) };
    }
    out[id] = {
      rec: { ...m.rec, lastSeenMs: m.lastSeenMs, demoChanged: m.demoChanged },
      config: { ok: m.config },
      lock: { ok: m.lock ?? null },
      registry: { ok: [...m.registry.values()] },
      audit: { ok: m.audit.slice(-1000) },
      webhooks: { ok: [...m.webhooks.values()] },
      usage,
      revoked,
    };
  }
  return out;
}

async function runSequence(make: () => WorkspaceStore, idList: string[], ops: Op[]): Promise<void> {
  const store = make();
  try {
    const ids = [...idList, 'ghost-never-created'];
    const models = new Map<string, Model>();
    const keys = new Set<string>(['k']);
    const history: string[] = [];
    const idOf = (w: number): string => ids[w % ids.length] as string;

    for (const op of ops) {
      history.push(op.t);
      const id = 'w' in op ? idOf(op.w) : '';
      const m = models.get(id);
      if ('k' in op) keys.add(op.k);
      const before = op.t === 'delete' || op.t === 'expire' ? await observe(store, ids, keys) : undefined;
      const d = store.scope(id);
      let real: Result;
      let want: Result;

      switch (op.t) {
        case 'create': {
          const rec = newRecord(id, op.now, op.tag);
          // The store rejects an id outside the base64url workspace-id shape, and any record field
          // holding a NUL (the tag reaches keyHash, sealedRootKey, rootPublic and session).
          const valid = ID_OK.test(id) && !hasNul(op.tag);
          real = await attempt(() => store.create(rec, op.cap));
          if (!valid || m !== undefined) want = gone;
          else if (models.size >= op.cap) want = { ok: 'full' };
          else {
            models.set(id, {
              rec,
              lastSeenMs: op.now,
              demoChanged: false,
              config: { servers: [], resources: {} },
              lock: undefined,
              registry: new Map(),
              usage: new Map(),
              revoked: new Set(),
              audit: [],
              webhooks: new Map(),
            });
            want = { ok: 'ok' };
          }
          break;
        }
        case 'touch':
          real = await attempt(() => d.touch(op.now));
          if (m) m.lastSeenMs = op.now;
          want = m ? { ok: null } : gone;
          break;
        case 'setKeyHash':
          real = await attempt(() => d.setKeyHash(op.v));
          if (m && !op.v.includes('\u0000')) m.rec = { ...m.rec, keyHash: op.v };
          want = m && !op.v.includes('\u0000') ? { ok: null } : m ? gone : gone;
          break;
        case 'setDemo':
          real = await attempt(() => d.setDemoChanged(op.v));
          if (m) m.demoChanged = op.v;
          want = m ? { ok: null } : gone;
          break;
        case 'cfgSave':
          real = await attempt(() => d.config.save(op.c));
          if (m && !hasNul(op.c)) m.config = structuredClone(op.c);
          want = m && !hasNul(op.c) ? { ok: null } : m ? gone : gone;
          break;
        case 'lockWrite':
          real = await attempt(() => d.lock.write(op.v));
          if (m && !op.v.includes('\u0000')) m.lock = op.v;
          want = m && !op.v.includes('\u0000') ? { ok: null } : m ? gone : gone;
          break;
        case 'regPut':
          real = await attempt(() => d.registry.put(op.r));
          if (m && !hasNul(op.r)) m.registry.set(op.r.id, structuredClone(op.r));
          want = m && !hasNul(op.r) ? { ok: null } : m ? gone : gone;
          break;
        case 'uInc': {
          const ok = m !== undefined && !op.k.includes('\u0000');
          real = await attempt(() => d.usage.increment(op.k));
          if (ok) {
            m.usage.set(op.k, (m.usage.get(op.k) ?? 0) + 1);
            want = { ok: m.usage.get(op.k) };
          } else want = gone;
          break;
        }
        case 'uRel': {
          const ok = m !== undefined && !op.k.includes('\u0000');
          real = await attempt(() => d.usage.release(op.k));
          if (ok) {
            const n = (m.usage.get(op.k) ?? 0) - 1;
            if (n > 0) m.usage.set(op.k, n);
            else if ((m.usage.get(op.k) ?? 0) > 0) m.usage.delete(op.k);
            want = { ok: null };
          } else want = gone;
          break;
        }
        case 'uReset':
          real = await attempt(() => d.usage.reset(op.k));
          if (m && !op.k.includes('\u0000')) m.usage.delete(op.k);
          want = m && !op.k.includes('\u0000') ? { ok: null } : gone;
          break;
        case 'revoke':
          real = await attempt(() => d.revocations.revoke(op.k));
          if (m && REVOCATION_ID.test(op.k)) m.revoked.add(op.k);
          want = m && REVOCATION_ID.test(op.k) ? { ok: null } : gone;
          break;
        case 'audit':
          real = await attempt(() => d.audit.append(op.line));
          if (m && !op.line.includes('\u0000')) m.audit = [...m.audit, op.line].slice(-AUDIT_ROWS);
          want = m && !op.line.includes('\u0000') ? { ok: null } : m ? gone : gone;
          break;
        case 'whPut': {
          // Replacing an id keeps its position (Map.set does too); the cap (10) is never reached by 3 ids.
          const ok = m !== undefined && op.d.id !== '' && !hasNul(op.d);
          real = await attempt(() => d.webhooks.put(op.d));
          if (ok) m.webhooks.set(op.d.id, structuredClone(op.d));
          want = ok ? { ok: null } : gone;
          break;
        }
        case 'whRemove': {
          const ok = m !== undefined && !op.id.includes('\u0000');
          real = await attempt(() => d.webhooks.remove(op.id));
          if (ok) m.webhooks.delete(op.id);
          want = ok ? { ok: null } : gone;
          break;
        }
        case 'delete':
          real = await attempt(() => d.delete());
          models.delete(id);
          want = m ? { ok: null } : gone;
          break;
        case 'expire': {
          real = await attempt(() => store.expireIdle(op.before));
          let n = 0;
          for (const [mid, mm] of models) {
            if (mm.lastSeenMs < op.before) {
              models.delete(mid);
              n++;
            }
          }
          want = { ok: n };
          break;
        }
      }
      expect(real, `result of ${op.t} on ${JSON.stringify(id)} after [${history.join(',')}]`).toEqual(want);

      const after = await observe(store, ids, keys);
      expect(after, `state after [${history.join(',')}]`).toEqual(expected(models, ids, keys));

      if (before !== undefined) {
        // Deleting or expiring workspaces must not change any workspace that survived.
        for (const sid of ids) {
          if (models.has(sid)) expect(after[sid], `survivor ${JSON.stringify(sid)} changed by ${op.t}`).toEqual(before[sid]);
        }
      }
      expect(await store.count()).toBe(models.size);
    }
  } finally {
    await store.close();
  }
}

const factories: Array<[string, () => WorkspaceStore]> = [
  ['memory', () => createMemoryWorkspaceStore({ auditRows: AUDIT_ROWS })],
  ['sqlite (:memory:)', () => createSqliteWorkspaceStore(':memory:', { auditRows: AUDIT_ROWS })],
];

describe.each(factories)('workspace isolation, %s store', (_name, make) => {
  // Feature: hosted-mode, Property 1: Workspace isolation
  // **Validates: Requirements 2.1, 2.2, 2.6**
  it(
    'Property 1: every workspace observes exactly what a model fed only its own operations predicts',
    async () => {
      await fc.assert(
        fc.asyncProperty(idsArb, fc.array(opArb, { minLength: 1, maxLength: 40 }), (ids, ops) => runSequence(make, ids, ops)),
      );
    },
    TIMEOUT_MS,
  );

  // Feature: hosted-mode, Property 1: Workspace isolation
  // **Validates: Requirements 2.1, 2.2, 2.6**
  it(
    'Property 1 (NUL bytes in ids and values): the same model equality holds',
    async () => {
      await fc.assert(
        fc.asyncProperty(nulIdsArb, fc.array(nulOpArb, { minLength: 1, maxLength: 40 }), (ids, ops) =>
          runSequence(make, ids, ops),
        ),
      );
    },
    TIMEOUT_MS,
  );
});
