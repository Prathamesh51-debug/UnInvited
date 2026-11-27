import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import { createSqliteWorkspaceStore } from '../../src/hosted/sqlite-store.js';
import {
  createMemoryTrackerStore,
  createSqliteTrackerStore,
  type TrackerHistoryStore,
  type TrackerStoreOptions,
} from '../../src/hosted/tracker-store.js';

const dir = mkdtempSync(join(tmpdir(), 'uninvited-tracker-'));
let n = 0;
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const factories: [string, (o?: TrackerStoreOptions) => TrackerHistoryStore][] = [
  ['memory', (o) => createMemoryTrackerStore(o)],
  ['sqlite', (o) => createSqliteTrackerStore(join(dir, 't' + String(n++), 'ws.db'), o)],
];

const snap = (...names: string[]) => names.map((name) => ({ name, fingerprint: 'fp-' + name }));

describe.each(factories)('tracker history store (%s)', (_name, make) => {
  it('stores rows, returns the latest change snapshot, and ignores unreachable rows for it', async () => {
    const s = make();
    expect(await s.lastSnapshot('a')).toBeUndefined();
    await s.appendHistory('a', { atMs: 1, kind: 'change', snapshot: snap('x'), toolsAdded: ['x'] });
    await s.appendHistory('a', { atMs: 2, kind: 'unreachable', detail: 'timeout' });
    expect(await s.lastSnapshot('a')).toEqual(snap('x'));
    const rows = await s.listHistory('a', 10);
    expect(rows.map((r) => r.kind)).toEqual(['unreachable', 'change']);
    expect(rows[1]?.toolsAdded).toEqual(['x']);
    expect(await s.lastSnapshot('b')).toBeUndefined();
    await s.close();
  });

  it('drops the oldest rows beyond the cap but keeps the last snapshot', async () => {
    const s = make({ maxRowsPerServer: 3 });
    await s.appendHistory('a', { atMs: 1, kind: 'change', snapshot: snap('x') });
    for (let i = 2; i <= 6; i++) await s.appendHistory('a', { atMs: i, kind: 'unreachable' });
    expect((await s.listHistory('a', 50)).map((r) => r.seq)).toEqual([6, 5, 4]);
    expect(await s.lastSnapshot('a')).toEqual(snap('x'));
    expect(await s.trimHistory('a', 1)).toBe(2);
    expect(await s.listHistory(undefined, 50)).toHaveLength(1);
    await s.close();
  });

  it('applies the cap per server and defaults to 200 rows', async () => {
    const s = make({ maxRowsPerServer: 2 });
    for (let i = 1; i <= 4; i++) await s.appendHistory('a', { atMs: i, kind: 'unreachable' });
    await s.appendHistory('b', { atMs: 9, kind: 'unreachable' });
    expect(await s.listHistory('a', 50)).toHaveLength(2);
    expect(await s.listHistory('b', 50)).toHaveLength(1);
    await s.close();

    const d = make();
    for (let i = 1; i <= 205; i++) await d.appendHistory('a', { atMs: i, kind: 'unreachable' });
    const rows = await d.listHistory('a', 500);
    expect(rows).toHaveLength(200);
    expect(rows[rows.length - 1]?.atMs).toBe(6);
    await d.close();
  });

  it('rejects NUL characters and bad input', async () => {
    const s = make();
    await expect(s.appendHistory('a\u0000', { atMs: 1, kind: 'unreachable' })).rejects.toThrow(/NUL/);
    await expect(s.appendHistory('a', { atMs: 1, kind: 'change', snapshot: snap('x\u0000') })).rejects.toThrow(/NUL/);
    await expect(s.appendHistory('a', { atMs: 1, kind: 'change' })).rejects.toThrow(/snapshot/);
    expect(await s.listHistory(undefined, 10)).toEqual([]);
    await s.close();
  });

  // Feature: change-watch, Property 5: Tracker history stays bounded and lastSnapshot follows change rows
  it('Property 5: row count never exceeds the cap and lastSnapshot is the newest change', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 5 }),
        fc.array(fc.option(fc.array(fc.constantFrom('a', 'b', 'c'), { maxLength: 3 }), { nil: undefined }), { maxLength: 25 }),
        async (cap, steps) => {
          const s = make({ maxRowsPerServer: cap });
          let expected: string[] | undefined;
          for (const [i, step] of steps.entries()) {
            if (step === undefined) await s.appendHistory('k', { atMs: i, kind: 'unreachable' });
            else {
              await s.appendHistory('k', { atMs: i, kind: 'change', snapshot: snap(...step) });
              expected = step;
            }
            expect((await s.listHistory('k', 1000)).length).toBeLessThanOrEqual(cap);
          }
          expect((await s.lastSnapshot('k'))?.map((e) => e.name)).toEqual(expected);
          await s.close();
        },
      ),
    );
    // Each run opens a fresh SQLite file, so the cost grows with FC_NUM_RUNS; the default 5 s limit is too small at 200 or 1000 runs.
  }, 300_000);
});

describe('sqlite tracker specifics', () => {
  it('migrates a v1 database to v2 keeping workspace data', async () => {
    const path = join(dir, 'v1', 'ws.db');
    const a = createSqliteWorkspaceStore(path);
    await a.create({ id: 'w', keyHash: 'h', sealedRootKey: 's', rootPublic: 'p', session: 'x', createdAtMs: 1 }, 5);
    await a.scope('w').audit.append('line');
    await a.close();
    const raw = new DatabaseSync(path);
    raw.exec('DROP TABLE tracker_history; DROP TABLE tracker_snapshot; DROP TABLE webhooks; UPDATE schema_version SET version = 1');
    raw.close();

    const t = createSqliteTrackerStore(path);
    await t.appendHistory('a', { atMs: 1, kind: 'change', snapshot: snap('x') });
    await t.close();
    const b = createSqliteWorkspaceStore(path);
    expect((await b.find('w'))?.id).toBe('w');
    expect(await b.scope('w').audit.recent(5)).toEqual(['line']);
    await b.close();
    const check = new DatabaseSync(path);
    expect(check.prepare('SELECT version FROM schema_version').get()).toMatchObject({ version: 3 });
    check.close();
    const again = createSqliteTrackerStore(path);
    expect(await again.listHistory('a', 5)).toHaveLength(1);
    await again.close();
  });

  it('keeps tracker data out of workspace expiry and deletion', async () => {
    const path = join(dir, 'sep', 'ws.db');
    const w = createSqliteWorkspaceStore(path);
    const t = createSqliteTrackerStore(path);
    await w.create({ id: 'w', keyHash: 'h', sealedRootKey: 's', rootPublic: 'p', session: 'x', createdAtMs: 1 }, 5);
    await t.appendHistory('w', { atMs: 1, kind: 'unreachable' });
    await w.scope('w').delete();
    await w.expireIdle(1e12);
    expect(await t.listHistory('w', 5)).toHaveLength(1);
    await t.close();
    await w.close();
  });

  it('refuses a newer schema version', async () => {
    const path = join(dir, 'newer', 'ws.db');
    await createSqliteTrackerStore(path).close();
    const raw = new DatabaseSync(path);
    raw.exec('UPDATE schema_version SET version = 99');
    raw.close();
    expect(() => createSqliteTrackerStore(path)).toThrow(/schema version/);
  });
});
