import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createFileUsageStore, createMemoryUsageStore } from '../src/usage-store.js';
import type { UsageStore } from '../src/usage-store.js';

const revocationId = fc.stringMatching(/^[0-9a-f]{64}$/);

async function withStore(
  kind: 'memory' | 'file',
  fn: (store: UsageStore) => Promise<void>,
): Promise<void> {
  if (kind === 'memory') {
    await fn(createMemoryUsageStore());
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), 'usage-prop-'));
  try {
    await fn(createFileUsageStore(dir));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('usage store call budgets', () => {
  for (const kind of ['memory', 'file'] as const) {
    // Feature: engine-remote-rules, Property 3: Call budgets admit at most the declared maximum
    // **Validates: Requirements 8.1, 8.2, 8.3, 8.4**
    it(`Property 3: call budgets admit at most the declared maximum (${kind})`, async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 20 }),
          fc.integer({ min: 0, max: 40 }),
          revocationId,
          async (budget, n, id) => {
            await withStore(kind, async (store) => {
              const counts = await Promise.all(Array.from({ length: n }, () => store.increment(id)));
              // The combined verdict is ALLOW exactly when the new count is within the budget.
              const allowed = counts.filter((c) => c <= budget).length;
              const denied = counts.filter((c) => c > budget).length;
              expect(allowed).toBeLessThanOrEqual(budget);
              expect(allowed).toBe(Math.min(n, budget));
              expect(allowed + denied).toBe(n);
              // Every increment gets a distinct count, so no two callers share a slot.
              expect(new Set(counts).size).toBe(n);
            });
          },
        ),
      );
    }, 120_000); // the file store fsyncs every increment, so many runs take a while
  }
});
