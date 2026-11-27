import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createSqliteWorkspaceStore, SQLITE_SCHEMA_VERSION } from '../../src/hosted/sqlite-store.js';
import { DatabaseSync } from 'node:sqlite';
import { runStoreContract } from './store-contract.js';
import type { NewWorkspace, WorkspaceStore } from '../../src/hosted/store.js';

const dir = mkdtempSync(join(tmpdir(), 'uninvited-sqlite-'));
let n = 0;
const opened: WorkspaceStore[] = [];
const track = (s: WorkspaceStore): WorkspaceStore => (opened.push(s), s);
afterAll(async () => {
  for (const s of opened) await s.close();
  rmSync(dir, { recursive: true, force: true });
});

runStoreContract('sqlite (:memory:)', (o) => track(createSqliteWorkspaceStore(':memory:', o)));
runStoreContract('sqlite (temp file)', (o) => track(createSqliteWorkspaceStore(join(dir, 'c' + String(n++), 'ws.db'), o)));

const rec = (id: string): NewWorkspace => ({
  id, keyHash: 'h', sealedRootKey: 's', rootPublic: 'p', session: 'x', createdAtMs: 1,
});

describe('sqlite store specifics', () => {
  it('persists across reopen, uses WAL, and records the schema version', async () => {
    const path = join(dir, 'persist', 'ws.db');
    const a = createSqliteWorkspaceStore(path);
    await a.create(rec('w'), 5);
    await a.scope('w').usage.increment('k');
    await a.scope('w').audit.append('line');
    await a.close();
    const b = createSqliteWorkspaceStore(path);
    expect((await b.find('w'))?.id).toBe('w');
    expect(await b.scope('w').usage.peek('k')).toBe(1);
    expect(await b.scope('w').audit.recent(5)).toEqual(['line']);
    await b.close();
    const raw = new DatabaseSync(path);
    expect(raw.prepare('PRAGMA journal_mode').get()).toMatchObject({ journal_mode: 'wal' });
    expect(raw.prepare('SELECT version FROM schema_version').get()).toMatchObject({ version: SQLITE_SCHEMA_VERSION });
    raw.close();
  });

  it('refuses a database with a newer schema version', async () => {
    const path = join(dir, 'newer', 'ws.db');
    await createSqliteWorkspaceStore(path).close();
    const raw = new DatabaseSync(path);
    raw.exec('UPDATE schema_version SET version = 99');
    raw.close();
    expect(() => createSqliteWorkspaceStore(path)).toThrow(/schema version/);
  });

  it('cascades deletes to every child table', async () => {
    const path = join(dir, 'cascade', 'ws.db');
    const s = createSqliteWorkspaceStore(path);
    await s.create(rec('w'), 5);
    const d = s.scope('w');
    await d.usage.increment('k');
    await d.revocations.revoke('k');
    await d.audit.append('l');
    await d.delete();
    await s.close();
    const raw = new DatabaseSync(path);
    for (const t of ['usage', 'revocations', 'audit', 'registry']) {
      expect(raw.prepare('SELECT COUNT(*) AS n FROM ' + t).get()).toMatchObject({ n: 0 });
    }
    raw.close();
  });
});