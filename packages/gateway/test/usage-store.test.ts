import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFileUsageStore, createMemoryUsageStore } from '../src/usage-store.js';
import type { UsageStore } from '../src/usage-store.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
async function tmp(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'usage-'));
  dirs.push(d);
  return d;
}

const id = 'a'.repeat(64);

function suite(name: string, make: () => Promise<UsageStore>) {
  describe(name, () => {
    it('increments 1, 2, 3 per id independently', async () => {
      const s = await make();
      expect(await s.increment(id)).toBe(1);
      expect(await s.increment(id)).toBe(2);
      expect(await s.increment(id)).toBe(3);
      expect(await s.increment('b'.repeat(64))).toBe(1);
    });
    it('peek reads the count without changing it', async () => {
      const s = await make();
      expect(await s.peek(id)).toBe(0);
      await s.increment(id);
      await s.increment(id);
      expect(await s.peek(id)).toBe(2);
      expect(await s.peek(id)).toBe(2);
      expect(await s.increment(id)).toBe(3);
    });
    it('reset returns the count to 0', async () => {
      const s = await make();
      await s.increment(id);
      await s.increment(id);
      await s.reset(id);
      expect(await s.increment(id)).toBe(1);
    });
    it('concurrent increments return distinct counts', async () => {
      const s = await make();
      const results = await Promise.all(Array.from({ length: 10 }, () => s.increment(id)));
      expect([...results].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    });
  });
}

suite('memory usage store', async () => createMemoryUsageStore());
suite('file usage store', async () => createFileUsageStore(await tmp()));

describe('file usage store persistence', () => {
  it('serializes concurrent reservations from independent instances', async () => {
    const dir = await tmp();
    const writers = [createFileUsageStore(dir), createFileUsageStore(dir)];
    const results = await Promise.all(Array.from({ length: 12 }, (_, index) => writers[index % writers.length]!.increment(id)));
    expect(results.sort((a, b) => a - b)).toEqual(Array.from({ length: 12 }, (_, index) => index + 1));
    expect(await writers[0]!.peek(id)).toBe(12);
  });
  it('persists across a fresh store on the same directory', async () => {
    const dir = await tmp();
    await createFileUsageStore(dir).increment(id);
    await createFileUsageStore(dir).increment(id);
    expect(await createFileUsageStore(dir).increment(id)).toBe(3);
  });
  it('creates a missing directory', async () => {
    const dir = join(await tmp(), 'nested', 'usage');
    expect(await createFileUsageStore(dir).increment(id)).toBe(1);
  });
  it('rejects ids that are unsafe as file names', async () => {
    const s = createFileUsageStore(await tmp());
    await expect(s.increment('../evil')).rejects.toThrow();
  });
});
