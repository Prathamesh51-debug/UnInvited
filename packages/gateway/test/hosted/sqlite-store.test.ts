import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createSqliteWorkspaceStore, SQLITE_SCHEMA_VERSION } from '../../src/hosted/sqlite-store.js';
import { DatabaseSync } from 'node:sqlite';
import { runStoreContract } from './store-contract.js';
import { WebhookQuotaError, WorkspaceGoneError, type NewWorkspace, type WorkspaceStore } from '../../src/hosted/store.js';
import type { WebhookDefinition } from '../../src/webhooks/types.js';

const wh = (id: string): WebhookDefinition => ({
  id, url: 'https://example.com/h', format: 'generic', subscribedTypes: ['tool_changed'], secretSealed: 'sealed', createdAtMs: 1,
});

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

  it.each([1, 2])('migrates a v%i database to v3 keeping its data', async (from) => {
    const path = join(dir, 'mig' + String(from), 'ws.db');
    const a = createSqliteWorkspaceStore(path);
    await a.create(rec('w'), 5);
    await a.scope('w').audit.append('line');
    await a.close();
    const raw = new DatabaseSync(path);
    raw.exec('DROP TABLE webhooks');
    if (from === 1) raw.exec('DROP TABLE tracker_history; DROP TABLE tracker_snapshot');
    raw.exec('UPDATE schema_version SET version = ' + String(from));
    raw.close();
    const b = createSqliteWorkspaceStore(path);
    expect(await b.scope('w').audit.recent(5)).toEqual(['line']);
    await b.scope('w').webhooks.put(wh('a'));
    expect(await b.scope('w').webhooks.count()).toBe(1);
    await b.close();
    const check = new DatabaseSync(path);
    expect(check.prepare('SELECT version FROM schema_version').get()).toMatchObject({ version: 3 });
    check.close();
  });

  it('stores webhooks per workspace, enforces the quota, and cascades on delete', async () => {
    const path = join(dir, 'wh', 'ws.db');
    const s = createSqliteWorkspaceStore(path, { maxWebhooks: 2 });
    await s.create(rec('w'), 5);
    await s.create(rec('v'), 5);
    const d = s.scope('w');
    await d.webhooks.put(wh('a'));
    await d.webhooks.put({ ...wh('b'), disabledAtMs: 9 });
    await expect(d.webhooks.put(wh('c'))).rejects.toBeInstanceOf(WebhookQuotaError);
    await d.webhooks.put({ ...wh('a'), url: 'https://example.org/new' });
    expect((await d.webhooks.list()).map((w) => w.id)).toEqual(['a', 'b']);
    expect((await d.webhooks.list())[0]?.url).toBe('https://example.org/new');
    expect((await d.webhooks.list())[1]?.disabledAtMs).toBe(9);
    expect(await s.scope('v').webhooks.list()).toEqual([]);
    await expect(d.webhooks.put({ ...wh('n'), url: 'https://x\0y' })).rejects.toThrow();
    await d.delete();
    await expect(d.webhooks.list()).rejects.toBeInstanceOf(WorkspaceGoneError);
    await s.close();
    await expect(d.webhooks.count()).rejects.toThrow();
    const raw = new DatabaseSync(path);
    expect(raw.prepare('SELECT COUNT(*) AS n FROM webhooks').get()).toMatchObject({ n: 0 });
    raw.close();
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