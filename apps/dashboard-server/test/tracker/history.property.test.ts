import fc from 'fast-check';
import { createMemoryTrackerStore, createSqliteTrackerStore } from '@uninvited/gateway/hosted';
import type { TrackerHistoryStore } from '@uninvited/gateway/hosted';
import type { UpstreamConnector } from '@uninvited/gateway';
import { describe, expect, it } from 'vitest';
import { pollOnce } from '../../src/tracker/scheduler.js';

const SERVER = { alias: 'pub', url: 'https://pub.example/mcp' };
const NAMES = ['a', 'b', 'c', 'd'] as const;

/** A tool set: tool name to description variant (0..2). Distinct variants have distinct fingerprints. */
type ToolSet = Record<string, number>;
type Step = { kind: 'up'; tools: ToolSet } | { kind: 'down' };

const toolSetArb: fc.Arbitrary<ToolSet> = fc
  .uniqueArray(fc.constantFrom(...NAMES), { maxLength: NAMES.length })
  .chain((names) =>
    fc.tuple(...names.map(() => fc.integer({ min: 0, max: 2 }))).map((variants) => {
      const set: ToolSet = {};
      names.forEach((n, i) => {
        set[n] = variants[i] ?? 0;
      });
      return set;
    }),
  );

// Repeats are likely because the pool is small; "down" steps are interleaved.
const stepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 3, arbitrary: toolSetArb.map((tools): Step => ({ kind: 'up', tools })) },
  { weight: 1, arbitrary: fc.constant<Step>({ kind: 'down' }) },
);

const keyOf = (t: ToolSet): string =>
  Object.keys(t)
    .sort()
    .map((n) => `${n}:${t[n]}`)
    .join('|');

/** In-memory stub transport that answers initialize and tools/list; no socket, no DNS. */
function stubConnector(current: { step: Step }): UpstreamConnector {
  return async () => {
    const step = current.step;
    if (step.kind === 'down') throw new Error('connect ECONNREFUSED');
    const tools = Object.entries(step.tools).map(([name, v]) => ({
      name,
      description: `tool ${name} v${v}`,
      inputSchema: { type: 'object', properties: {} },
    }));
    const transport: {
      onmessage?: (m: unknown) => void;
      onclose?: () => void;
      start(): Promise<void>;
      send(m: { id?: number; method?: string; params?: { protocolVersion?: string } }): Promise<void>;
      close(): Promise<void>;
    } = {
      start: async () => undefined,
      close: async () => {
        transport.onclose?.();
      },
      send: async (m) => {
        if (m.id === undefined) return; // notification
        const result =
          m.method === 'initialize'
            ? { protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'stub', version: '0' } }
            : m.method === 'tools/list'
              ? { tools }
              : {};
        queueMicrotask(() => transport.onmessage?.({ jsonrpc: '2.0', id: m.id, result }));
      },
    };
    return transport as never;
  };
}

const stores: Array<[string, (cap: number) => TrackerHistoryStore]> = [
  ['memory', (cap) => createMemoryTrackerStore({ maxRowsPerServer: cap })],
  ['sqlite', (cap) => createSqliteTrackerStore(':memory:', { maxRowsPerServer: cap })],
];

describe.each(stores)('tracker history (%s store)', (_name, makeStore) => {
  // Feature: change-watch, Property 5: Tracker history records a change iff the fingerprint set differs from the last stored snapshot, and history stays bounded
  // **Validates: Requirements 3.3, 3.4, 3.5, 3.6**
  it('Property 5: change rows iff snapshot differs from last stored; unreachable keeps snapshot; history bounded', { timeout: 120_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(stepArb, { maxLength: 14 }), fc.integer({ min: 1, max: 4 }), async (steps, cap) => {
        const store = makeStore(cap);
        try {
          const current = { step: { kind: 'down' } as Step };
          const connector = stubConnector(current);
          let clock = 1_000;
          let storedKey: string | undefined;
          let appended = 0;
          let lastSeq = 0;
          for (const step of steps) {
            current.step = step;
            const { skipped, results } = await pollOnce([SERVER], store, connector, { now: () => clock++, timeoutMs: 5_000 });
            expect(skipped).toBe(false);
            const outcome = results[0]?.outcome;
            const newest = (await store.listHistory(SERVER.alias, 1))[0];
            if (step.kind === 'down') {
              expect(outcome).toBe('unreachable');
              appended++;
              expect(newest?.kind).toBe('unreachable');
            } else {
              const key = keyOf(step.tools);
              if (key !== storedKey) {
                expect(outcome).toBe('change');
                appended++;
                expect(newest?.kind).toBe('change');
                storedKey = key;
              } else {
                expect(outcome).toBe('unchanged');
                expect(newest?.seq ?? 0).toBe(lastSeq);
              }
            }
            lastSeq = newest?.seq ?? 0;
            // The stored snapshot is always the last "up" snapshot, never altered by an unreachable poll.
            const snap = await store.lastSnapshot(SERVER.alias);
            expect(snap === undefined ? undefined : snap.map((e) => e.name).join(',')).toBe(
              storedKey === undefined ? undefined : storedKey.split('|').filter(Boolean).map((p) => p.split(':')[0]).join(','),
            );
            const rows = await store.listHistory(SERVER.alias, 1000);
            expect(rows.length).toBeLessThanOrEqual(cap);
            expect(rows.length).toBe(Math.min(cap, appended));
          }
        } finally {
          await store.close();
        }
      }),
    );
  });
});
