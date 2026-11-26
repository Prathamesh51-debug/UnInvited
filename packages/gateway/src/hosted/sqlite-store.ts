import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { UsageStore } from '../usage-store.js';
import type { RevocationStore } from '../revocation-store.js';
import { DEFAULT_AUDIT_ROWS } from './memory-store.js';
import {
  WorkspaceGoneError,
  type NewWorkspace,
  type RegistryRow,
  type StoredConfig,
  type WorkspaceData,
  type WorkspaceRecord,
  type WorkspaceStore,
} from './store.js';
import { assertNoNul, assertWorkspaceId, isWorkspaceId } from './store-validation.js';

export const SQLITE_SCHEMA_VERSION = 1;

export interface SqliteStoreOptions {
  /** Newest audit lines kept per workspace (`WS_AUDIT_ROWS`). */
  auditRows?: number;
}

// Constant DDL only; no value is ever spliced into SQL text. Every child table leads with workspace_id.
const SCHEMA = `
CREATE TABLE schema_version (version INTEGER NOT NULL);
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,
  sealed_root_key TEXT NOT NULL,
  root_public TEXT NOT NULL,
  session TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  last_seen_ms INTEGER NOT NULL,
  demo_changed INTEGER NOT NULL DEFAULT 0,
  config_json TEXT NOT NULL,
  lock_text TEXT
);
CREATE INDEX workspaces_last_seen ON workspaces (last_seen_ms);
CREATE TABLE registry (
  workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  row_json TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE TABLE usage (
  workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, key)
);
CREATE TABLE revocations (
  workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  PRIMARY KEY (workspace_id, key)
);
CREATE TABLE audit (
  workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  line TEXT NOT NULL,
  PRIMARY KEY (workspace_id, seq)
);
`;

const REVOCATION_ID = /^[^\s\p{Cc}]+$/u;
const EMPTY_CONFIG = JSON.stringify({ servers: [], resources: {} } satisfies StoredConfig);

type Row = Record<string, unknown>;

export function createSqliteWorkspaceStore(dbPath: string, options: SqliteStoreOptions = {}): WorkspaceStore {
  const auditRows = options.auditRows ?? DEFAULT_AUDIT_ROWS;
  if (!Number.isSafeInteger(auditRows) || auditRows < 1) throw new RangeError('auditRows must be a positive integer');

  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  let closed = false;

  const all = (sql: string, ...p: SQLInputValue[]): Row[] => db.prepare(sql).all(...p) as Row[];
  const one = (sql: string, ...p: SQLInputValue[]): Row | undefined => db.prepare(sql).get(...p) as Row | undefined;
  const run = (sql: string, ...p: SQLInputValue[]): number => Number(db.prepare(sql).run(...p).changes);

  function tx<T>(fn: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (e) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // already rolled back
      }
      throw e;
    }
  }

  try {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA foreign_keys = ON');
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA synchronous = NORMAL');
    tx(() => {
      const has = one("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'schema_version'");
      if (has === undefined) {
        db.exec(SCHEMA);
        run('INSERT INTO schema_version (version) VALUES (?)', SQLITE_SCHEMA_VERSION);
      } else {
        const v = Number(one('SELECT MAX(version) AS v FROM schema_version')?.['v']);
        if (v !== SQLITE_SCHEMA_VERSION) throw new Error(`unsupported schema version ${String(v)}`);
      }
    });
  } catch (e) {
    db.close();
    throw e;
  }

  const requireWorkspace = (id: string): void => {
    if (closed || !isWorkspaceId(id) || one('SELECT 1 AS x FROM workspaces WHERE id = ?', id) === undefined) throw new WorkspaceGoneError();
  };
  /** Runs `fn` in a transaction after checking the workspace still exists; failures become rejections. */
  const act = <T>(id: string, fn: () => T): Promise<T> => {
    try {
      return Promise.resolve(
        tx(() => {
          requireWorkspace(id);
          return fn();
        }),
      );
    } catch (e) {
      return Promise.reject(e);
    }
  };

  const toRecord = (r: Row): WorkspaceRecord => ({
    id: r['id'] as string,
    keyHash: r['key_hash'] as string,
    sealedRootKey: r['sealed_root_key'] as string,
    rootPublic: r['root_public'] as string,
    session: r['session'] as string,
    createdAtMs: Number(r['created_at_ms']),
    lastSeenMs: Number(r['last_seen_ms']),
    demoChanged: Number(r['demo_changed']) === 1,
  });

  function scope(id: string): WorkspaceData {
    const usage: UsageStore = {
      increment: (k) =>
        act(id, () => {
          assertNoNul(k, 'usage key');
          run(
            'INSERT INTO usage (workspace_id, key, count) VALUES (?, ?, 1) ' +
              'ON CONFLICT (workspace_id, key) DO UPDATE SET count = MIN(count + 1, ?)',
            id,
            k,
            Number.MAX_SAFE_INTEGER,
          );
          return Number(one('SELECT count FROM usage WHERE workspace_id = ? AND key = ?', id, k)?.['count']);
        }),
      release: (k) =>
        act(id, () => {
          assertNoNul(k, 'usage key');
          run('UPDATE usage SET count = count - 1 WHERE workspace_id = ? AND key = ? AND count > 0', id, k);
          run('DELETE FROM usage WHERE workspace_id = ? AND key = ? AND count <= 0', id, k);
        }),
      peek: (k) =>
        act(id, () => {
          assertNoNul(k, 'usage key');
          return Number(one('SELECT count FROM usage WHERE workspace_id = ? AND key = ?', id, k)?.['count'] ?? 0);
        }),
      reset: (k) =>
        act(id, () => {
          assertNoNul(k, 'usage key');
          run('DELETE FROM usage WHERE workspace_id = ? AND key = ?', id, k);
        }),
    };
    const revocations: RevocationStore = {
      revoke: (k) =>
        act(id, () => {
          assertNoNul(k, 'revocation id');
          if (!REVOCATION_ID.test(k)) throw new TypeError('invalid revocation id');
          run('INSERT OR IGNORE INTO revocations (workspace_id, key) VALUES (?, ?)', id, k);
        }),
      isRevoked: (k) =>
        act(id, () => {
          assertNoNul(k, 'revocation id');
          return one('SELECT 1 AS x FROM revocations WHERE workspace_id = ? AND key = ?', id, k) !== undefined;
        }),
    };
    return {
      touch: (nowMs) => act(id, () => void run('UPDATE workspaces SET last_seen_ms = ? WHERE id = ?', nowMs, id)),
      setKeyHash: (hash) =>
        act(id, () => {
          assertNoNul(hash, 'key hash');
          run('UPDATE workspaces SET key_hash = ? WHERE id = ?', hash, id);
        }),
      delete: () => act(id, () => void run('DELETE FROM workspaces WHERE id = ?', id)),
      config: {
        load: () =>
          act(id, () => JSON.parse(one('SELECT config_json FROM workspaces WHERE id = ?', id)?.['config_json'] as string) as StoredConfig),
        save: (c) =>
          act(id, () => {
            assertNoNul(c, 'config');
            run('UPDATE workspaces SET config_json = ? WHERE id = ?', JSON.stringify(c), id);
          }),
      },
      lock: {
        read: () =>
          act(id, () => (one('SELECT lock_text FROM workspaces WHERE id = ?', id)?.['lock_text'] as string | null | undefined) ?? undefined),
        write: (text) =>
          act(id, () => {
            assertNoNul(text, 'lock text');
            run('UPDATE workspaces SET lock_text = ? WHERE id = ?', text, id);
          }),
      },
      registry: {
        list: () =>
          act(id, () =>
            all('SELECT row_json FROM registry WHERE workspace_id = ? ORDER BY rowid', id).map(
              (r) => JSON.parse(r['row_json'] as string) as RegistryRow,
            ),
          ),
        put: (r) =>
          act(id, () => {
            assertNoNul(r, 'registry row');
            run(
              'INSERT INTO registry (workspace_id, id, row_json) VALUES (?, ?, ?) ' +
                'ON CONFLICT (workspace_id, id) DO UPDATE SET row_json = excluded.row_json',
              id,
              r.id,
              JSON.stringify(r),
            );
          }),
      },
      usage,
      revocations,
      audit: {
        append: (line) =>
          act(id, () => {
            assertNoNul(line, 'audit line');
            const seq = Number(one('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM audit WHERE workspace_id = ?', id)?.['n']);
            run('INSERT INTO audit (workspace_id, seq, line) VALUES (?, ?, ?)', id, seq, line);
            run('DELETE FROM audit WHERE workspace_id = ? AND seq <= ?', id, seq - auditRows);
          }),
        recent: (limit) =>
          act(id, () => {
            const n = Math.max(0, Math.floor(limit));
            if (n === 0) return [];
            return all('SELECT line FROM audit WHERE workspace_id = ? ORDER BY seq DESC LIMIT ?', id, n)
              .map((r) => r['line'] as string)
              .reverse();
          }),
      },
      setDemoChanged: (v) => act(id, () => void run('UPDATE workspaces SET demo_changed = ? WHERE id = ?', v ? 1 : 0, id)),
    };
  }

  const guard = <T>(fn: () => T): Promise<T> => {
    try {
      return Promise.resolve(fn());
    } catch (e) {
      return Promise.reject(e);
    }
  };

  return {
    create: (rec: NewWorkspace, cap: number) =>
      guard(() => {
        if (closed) throw new WorkspaceGoneError();
        assertWorkspaceId(rec.id);
        assertNoNul([rec.keyHash, rec.sealedRootKey, rec.rootPublic, rec.session], 'workspace record');
        return tx(() => {
          if (one('SELECT 1 AS x FROM workspaces WHERE id = ?', rec.id) !== undefined) {
            throw new Error('workspace id already exists');
          }
          if (Number(one('SELECT COUNT(*) AS n FROM workspaces')?.['n']) >= cap) return 'full' as const;
          run(
            'INSERT INTO workspaces (id, key_hash, sealed_root_key, root_public, session, created_at_ms, last_seen_ms, demo_changed, config_json) ' +
              'VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)',
            rec.id,
            rec.keyHash,
            rec.sealedRootKey,
            rec.rootPublic,
            rec.session,
            rec.createdAtMs,
            rec.createdAtMs,
            EMPTY_CONFIG,
          );
          return 'ok' as const;
        });
      }),
    find: (id) =>
      guard(() => {
        if (closed || !isWorkspaceId(id)) return undefined;
        const r = one('SELECT * FROM workspaces WHERE id = ?', id);
        return r === undefined ? undefined : toRecord(r);
      }),
    scope,
    count: () => guard(() => (closed ? 0 : Number(one('SELECT COUNT(*) AS n FROM workspaces')?.['n']))),
    expireIdle: (beforeMs) =>
      guard(() => {
        if (closed) return 0;
        return tx(() => run('DELETE FROM workspaces WHERE last_seen_ms < ?', beforeMs));
      }),
    close: () =>
      guard(() => {
        if (closed) return;
        closed = true;
        db.close();
      }),
  };
}
