import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { createRegistry } from '../src/registry.js';
import type { RunnerOptions, SandboxEvent } from '../src/registry.js';

let base: string;
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'sbx-registry-prop-'));
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

type Cmd = { kind: 'run' | 'reset'; sb: number };

describe('registry properties', () => {
  // Feature: scenarios-dashboard, Property 1: Sandbox event isolation
  it('Property 1: events reach only their own sandbox, and all of them', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 4 }),
        fc.array(fc.record({ kind: fc.constantFrom('run', 'reset'), sb: fc.nat(3) }), { maxLength: 12 }),
        fc.array(fc.nat(3), { minLength: 1, maxLength: 6 }),
        async (count, rawCmds, rawSubs) => {
          let n = 0;
          const registry = createRegistry({
            baseDir: base,
            maxSandboxes: 10,
            ttlMs: 1_000_000,
            maxBuffered: 10_000,
            runTimeoutMs: 20_000,
            maxSubscribers: 100,
            now: () => 0,
            newId: () => String(++n).padStart(22, 'a'),
            runner: async (name: string, o: RunnerOptions) => {
              // The scenario name carries the sandbox tag; the runner echoes it in every event.
              o.onStep?.({ index: 0, op: 'call', label: name, reasons: [], audit: [] });
              await Promise.resolve();
              o.onAudit?.('A', { kind: name, reasons: [] });
              return { scenario: name, title: name, steps: [], allowed: 0, denied: 0 };
            },
          });
          try {
            const ids: string[] = [];
            for (let i = 0; i < count; i++) {
              const c = await registry.create();
              if (!c.ok) throw new Error('create failed');
              ids.push(c.id);
            }
            const tagOf = (i: number): string => `tag-${i}`;
            const got = ids.map(() => [] as SandboxEvent[][]);
            rawSubs.forEach((s) => {
              const i = s % count;
              const sink: SandboxEvent[] = [];
              got[i]?.push(sink);
              registry.subscribe(ids[i] as string, 0, (e) => sink.push(e));
            });
            const cmds: Cmd[] = rawCmds.map((c) => ({ kind: c.kind, sb: c.sb % count }));
            const expected = ids.map(() => 0);
            await Promise.all(
              cmds.map(async (c) => {
                const id = ids[c.sb] as string;
                if (c.kind === 'run') {
                  const r = await registry.run(id, tagOf(c.sb));
                  if (r.ok) expected[c.sb] = (expected[c.sb] as number) + 4; // started, trace, audit, finished
                } else {
                  if ((await registry.reset(id)) === 'ok') expected[c.sb] = (expected[c.sb] as number) + 1;
                }
              }),
            );
            for (let i = 0; i < count; i++) {
              for (const sink of got[i] ?? []) {
                for (const e of sink) {
                  const d = e.data as { label?: string; kind?: string; scenario?: string };
                  const tag = d.label ?? d.kind ?? d.scenario;
                  if (tag !== undefined && tag !== tagOf(i)) throw new Error(`foreign tag ${tag} in sandbox ${i}`);
                }
                if (sink.length !== expected[i]) throw new Error(`sandbox ${i}: ${sink.length} events, expected ${expected[i]}`);
              }
            }
          } finally {
            await registry.close();
          }
        },
      ),
    );
  });
});
