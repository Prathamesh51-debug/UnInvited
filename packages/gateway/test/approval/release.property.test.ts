import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import { createFileApprovalStore } from '../../src/approval/file-store.js';
import { createApprovalGate } from '../../src/approval/gate.js';
import { createMemoryApprovalStore } from '../../src/approval/memory-store.js';
import type { ApprovalGate, ApprovalSettings, ApprovalStore, GateResult } from '../../src/approval/types.js';
import type { CallContext } from '../../src/decision.js';

const resources = { files: { read: { arg: 'path' } } };
const settings: ApprovalSettings = {
  rules: [{ tool: 'files/read', resourcePrefix: '/hr/' }],
  holdMs: 1000,
  graceMs: 5000,
  maxPending: 3,
};
const START = 1_000_000;
const stats = { releases: 0 };

// Call variants: they differ in resource, extra argument, or fingerprint, so a grant for one must not release another.
const VARIANTS: { path: string; extra?: number; fp: string }[] = [
  { path: '/hr/a', fp: 'fp1' },
  { path: '/hr/a', extra: 1, fp: 'fp1' },
  { path: '/hr/b', fp: 'fp1' },
  { path: '/hr/a', fp: 'fp2' },
];
const ctxOf = (i: number): CallContext => {
  const v = VARIANTS[i]!;
  return {
    alias: 'files',
    tool: 'read',
    args: { path: v.path, note: 'secret-note', ...(v.extra !== undefined ? { extra: v.extra } : {}) },
    fingerprint: v.fp,
  };
};

type Action =
  | { t: 'call'; gate: number; v: number; n: number; y: number }
  | { t: 'decide'; store: number; pick: number; d: 'allow' | 'deny'; y: number }
  | { t: 'replay'; store: number; pick: number; d: 'allow' | 'deny'; y: number }
  | { t: 'race'; pick: number; second: 'allow' | 'deny'; y: number }
  | { t: 'advance'; ms: number; y: number }
  | { t: 'abort'; pick: number; y: number }
  | { t: 'close'; gate: number; y: number };

const y = fc.nat(2);
const actionArb: fc.Arbitrary<Action> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ t: fc.constant('call' as const), gate: fc.nat(1), v: fc.nat(VARIANTS.length - 1), n: fc.integer({ min: 1, max: 2 }), y }) },
  { weight: 4, arbitrary: fc.record({ t: fc.constant('decide' as const), store: fc.nat(1), pick: fc.nat(10), d: fc.constantFrom('allow' as const, 'deny' as const), y }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('replay' as const), store: fc.nat(1), pick: fc.nat(50), d: fc.constantFrom('allow' as const, 'deny' as const), y }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('race' as const), pick: fc.nat(10), second: fc.constantFrom('allow' as const, 'deny' as const), y }) },
  { weight: 3, arbitrary: fc.record({ t: fc.constant('advance' as const), ms: fc.constantFrom(250, 1000, 6000), y }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('abort' as const), pick: fc.nat(10), y }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('close' as const), gate: fc.nat(1), y }) },
);

interface Call {
  variant: number;
  ac: AbortController;
  done: boolean;
  result?: GateResult;
  error?: unknown;
}

const real = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const yieldTicks = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r));
};

/** Runs one generated interleaving against two gates over stores `a` and `b`; returns the first violation. */
async function runScenario(a: ApprovalStore, b: ApprovalStore, actions: Action[]): Promise<string | undefined> {
  await a.clear();
  await b.clear();
  const clock = { t: START };
  const sleepers = new Set<() => void>();
  const sleep = (_ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise<void>((resolve) => {
      if (signal?.aborted === true) return resolve();
      const wake = (): void => {
        sleepers.delete(wake);
        resolve();
      };
      sleepers.add(wake);
      signal?.addEventListener('abort', wake, { once: true });
    });
  const step = (ms: number): void => {
    clock.t += ms;
    for (const w of [...sleepers]) w();
  };
  const stores = [a, b];
  const gates: ApprovalGate[] = stores.map((store) =>
    createApprovalGate({ store, resources, rules: { load: async () => settings }, now: () => clock.t, sleep, pollMs: 250 }),
  );
  const calls: Call[] = [];
  const seen = new Set<string>();
  const allowed = new Set<string>();
  const idVariants = new Map<string, Set<number>>();

  const note = (id: string): void => void seen.add(id);
  const decide = async (s: ApprovalStore, id: string, d: 'allow' | 'deny'): Promise<void> => {
    const r = await s.decide(s.scope, id, d, clock.t);
    if (r === 'ok' && d === 'allow') allowed.add(id);
  };
  const listIds = async (): Promise<string[]> => {
    const ids = (await a.list(clock.t)).map((r) => r.id);
    ids.forEach(note);
    return ids;
  };

  try {
    for (const act of actions) {
      switch (act.t) {
        case 'call':
          for (let k = 0; k < act.n; k++) {
            const call: Call = { variant: act.v, ac: new AbortController(), done: false };
            calls.push(call);
            gates[act.gate]!.check(ctxOf(act.v), call.ac.signal).then(
              (r) => {
                call.result = r;
                call.done = true;
              },
              (e: unknown) => {
                call.error = e;
                call.done = true;
              },
            );
          }
          break;
        case 'decide': {
          const ids = await listIds();
          if (ids.length > 0) await decide(stores[act.store]!, ids[act.pick % ids.length]!, act.d);
          break;
        }
        case 'replay': {
          await listIds();
          const all = [...seen];
          if (all.length > 0) await decide(stores[act.store]!, all[act.pick % all.length]!, act.d);
          break;
        }
        case 'race': {
          const ids = await listIds();
          if (ids.length > 0) {
            const id = ids[act.pick % ids.length]!;
            await Promise.all([decide(a, id, 'allow'), decide(b, id, act.second)]);
          }
          break;
        }
        case 'advance':
          step(act.ms);
          break;
        case 'abort': {
          const c = calls[act.pick % Math.max(1, calls.length)];
          c?.ac.abort();
          break;
        }
        case 'close':
          await gates[act.gate]!.close();
          break;
      }
      await yieldTicks(act.y);
    }

    // Drain: advance the clock until every call returns. A call that never returns is a violation.
    // The gate depends only on the injected clock and sleep, but the file store does real I/O, so under load a
    // step can land while a call is mid-read. Bound the drain by real time (generous), not by iteration count.
    const deadline = Date.now() + 20_000;
    while (calls.some((c) => !c.done) && Date.now() < deadline) {
      step(2000);
      await real(5);
    }
    if (calls.some((c) => !c.done)) return 'a call never returned after the clock advanced past every limit';
    for (const g of gates) await g.close();

    const releases = new Map<string, number>();
    for (const c of calls) {
      if (c.error !== undefined) return `check threw: ${String(c.error)}`;
      const r = c.result!;
      if ('id' in r && r.id !== undefined) {
        note(r.id);
        const set = idVariants.get(r.id) ?? new Set<number>();
        set.add(c.variant);
        idVariants.set(r.id, set);
      }
      if (r.kind === 'release') {
        stats.releases++;
        releases.set(r.id, (releases.get(r.id) ?? 0) + 1);
        if (r.fingerprint !== VARIANTS[c.variant]!.fp) return `release of ${r.id} carries fingerprint ${r.fingerprint} for variant ${c.variant}`;
      }
    }
    for (const [id, n] of releases) {
      if (n > 1) return `request ${id} was released ${n} times`;
      if (!allowed.has(id)) return `request ${id} was released without an Allow`;
    }
    for (const [id, vs] of idVariants) {
      if (vs.size > 1) return `request ${id} served different calls: variants ${[...vs].join(',')}`;
    }
    return undefined;
  } finally {
    for (const c of calls) c.ac.abort();
    for (const g of gates) await g.close().catch(() => {});
    step(0);
  }
}

describe('human-approval release', () => {
  const dirs: string[] = [];
  afterAll(async () => {
    for (const d of dirs) await rm(d, { recursive: true, force: true }).catch(() => {});
  });

  // Feature: human-approval, Property 1: A held call is forwarded at most once, and only after an Allow for its id
  it('Property 1: a held call is forwarded at most once and only after an Allow for its id (memory store)', async () => {
    const store = createMemoryApprovalStore('ws');
    await fc.assert(
      fc.asyncProperty(fc.array(actionArb, { maxLength: 24 }), async (actions) => {
        const violation = await runScenario(store, store, actions);
        expect(violation).toBeUndefined();
      }),
    );
    expect(stats.releases).toBeGreaterThan(0); // the property is not vacuous
  }, 300_000);

  // Feature: human-approval, Property 1: A held call is forwarded at most once, and only after an Allow for its id
  it('Property 1: a held call is forwarded at most once and only after an Allow for its id (file store, two instances on one directory)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'uninvited-release-'));
    dirs.push(root);
    const dir = join(root, 'approvals');
    const a = await createFileApprovalStore('ws', { dir });
    const b = await createFileApprovalStore('ws', { dir });
    await fc.assert(
      fc.asyncProperty(fc.array(actionArb, { maxLength: 24 }), async (actions) => {
        const violation = await runScenario(a, b, actions);
        expect(violation).toBeUndefined();
      }),
    );
    expect(stats.releases).toBeGreaterThan(0);
  }, 600_000);
});
