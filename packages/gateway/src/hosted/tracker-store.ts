import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { FieldChange } from '@uninvited/core';
import { migrateSchema } from './sqlite-store.js';
import { assertNoNul, StoreValueError } from './store-validation.js';

/**
 * Operator-level history of the public tracker. It is deliberately a separate interface from
 * `WorkspaceStore`/`WorkspaceData`: rows carry no workspace id and no workspace scope can reach them.
 */

export const MAX_HISTORY_ROWS_PER_SERVER = 200;

export interface TrackerSnapshotEntry {
  name: string;
  fingerprint: string;
}

export interface TrackerChangedTool {
  name: string;
  diff: FieldChange[];
}

/** A row to append; the store assigns `seq`. */
export interface NewTrackerHistoryRow {
  atMs: number;
  kind: 'change' | 'unreachable';
  /** Required for `change`: the full sorted snapshot after this change. Ignored for `unreachable`. */
  snapshot?: TrackerSnapshotEntry[];
  toolsAdded?: string[];
  toolsRemoved?: string[];
  toolsChanged?: TrackerChangedTool[];
  /** Reason code only for `unreachable`, never raw error text. */
  detail?: string;
}

export interface TrackerHistoryRow {
  serverAlias: string;
  seq: number;
  atMs: number;
  kind: 'change' | 'unreachable';
  toolsAdded: string[];
  toolsRemoved: string[];
  toolsChanged: TrackerChangedTool[];
  detail?: string;
}

export interface TrackerHistoryStore {
  /** Appends a row and, in the same step, drops the oldest rows beyond the cap. Returns the stored row. */
  appendHistory(alias: string, row: NewTrackerHistoryRow): Promise<TrackerHistoryRow>;
  /** Snapshot of the newest `change` row ever stored for the alias; `unreachable` rows never replace it. */
  lastSnapshot(alias: string): Promise<TrackerSnapshotEntry[] | undefined>;
  /** Deletes the oldest rows so at most `max` remain; returns how many were removed. */
  trimHistory(alias: string, max: number): Promise<number>;
  /** Newest first. `alias` omitted means all servers (ordered by time, then alias, then seq). */
  listHistory(alias: string | undefined, limit: number): Promise<TrackerHistoryRow[]>;
  close(): Promise<void>;
}

export interface TrackerStoreOptions {
  /** Rows kept per server (`MAX_HISTORY_ROWS_PER_SERVER` by default). */
  maxRowsPerServer?: number;
}

function resolveMax(options: TrackerStoreOptions): number {
  const max = options.maxRowsPerServer ?? MAX_HISTORY_ROWS_PER_SERVER;
  if (!Number.isSafeInteger(max) || max < 1) throw new RangeError('maxRowsPerServer must be a positive integer');
  return max;
}

function validate(alias: string, row: NewTrackerHistoryRow): void {
  if (typeof alias !== 'string' || alias.length === 0) throw new StoreValueError('tracker alias', 'must be a non-empty string');
  assertNoNul(alias, 'tracker alias');
  assertNoNul(row, 'tracker history row');
  if (row.kind !== 'change' && row.kind !== 'unreachable') throw new TypeError('invalid tracker row kind');
  if (!Number.isSafeInteger(row.atMs)) throw new TypeError('atMs must be an integer');
  if (row.kind === 'change' && row.snapshot === undefined) throw new TypeError('a change row needs a snapshot');
}

function toRow(alias: string, seq: number, row: NewTrackerHistoryRow): TrackerHistoryRow {
  const out: TrackerHistoryRow = {
    serverAlias: alias,
    seq,
    atMs: row.atMs,
    kind: row.kind,
    toolsAdded: [...(row.toolsAdded ?? [])],
    toolsRemoved: [...(row.toolsRemoved ?? [])],
    toolsChanged: (row.toolsChanged ?? []).map((t) => ({ name: t.name, diff: [...t.diff] })),
  };
  if (row.detail !== undefined) out.detail = row.detail;
  return out;
}

const newestFirst = (a: TrackerHistoryRow, b: TrackerHistoryRow): number =>
  b.atMs - a.atMs || (a.serverAlias < b.serverAlias ? -1 : a.serverAlias > b.serverAlias ? 1 : 0) || b.seq - a.seq;

const guard = <T>(fn: () => T): Promise<T> => {
  try {
    return Promise.resolve(fn());
  } catch (e) {
    return Promise.reject(e);
  }
};

export function createMemoryTrackerStore(options: TrackerStoreOptions = {}): TrackerHistoryStore {
  const cap = resolveMax(options);
  const rows = new Map<string, TrackerHistoryRow[]>();
  const snapshots = new Map<string, TrackerSnapshotEntry[]>();
  const nextSeq = new Map<string, number>();
  const trim = (alias: string, max: number): number => {
    const list = rows.get(alias) ?? [];
    const drop = Math.max(0, list.length - max);
    if (drop > 0) list.splice(0, drop);
    return drop;
  };
  return {
    appendHistory: (alias, row) =>
      guard(() => {
        validate(alias, row);
        const seq = (nextSeq.get(alias) ?? 0) + 1;
        nextSeq.set(alias, seq);
        const stored = toRow(alias, seq, row);
        const list = rows.get(alias) ?? [];
        list.push(stored);
        rows.set(alias, list);
        if (row.kind === 'change') snapshots.set(alias, structuredClone(row.snapshot ?? []));
        trim(alias, cap);
        return structuredClone(stored);
      }),
    lastSnapshot: (alias) => guard(() => structuredClone(snapshots.get(alias))),
    trimHistory: (alias, max) =>
      guard(() => {
        if (!Number.isSafeInteger(max) || max < 1) throw new RangeError('max must be a positive integer');
        return trim(alias, max);
      }),
    listHistory: (alias, limit) =>
      guard(() => {
        const n = Math.max(0, Math.floor(limit));
        const src = alias === undefined ? [...rows.values()].flat() : (rows.get(alias) ?? []);
        return structuredClone([...src].sort(newestFirst).slice(0, n));
      }),
    close: () => Promise.resolve(),
  };
}

export function createSqliteTrackerStore(dbPath: string, options: TrackerStoreOptions = {}): TrackerHistoryStore {
  const cap = resolveMax(options);
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  let closed = false;
  try {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA synchronous = NORMAL');
    migrateSchema(db);
  } catch (e) {
    db.close();
    throw e;
  }

  type Row = Record<string, unknown>;
  const all = (sql: string, ...p: SQLInputValue[]): Row[] => db.prepare(sql).all(...p) as Row[];
  const one = (sql: string, ...p: SQLInputValue[]): Row | undefined => db.prepare(sql).get(...p) as Row | undefined;
  const run = (sql: string, ...p: SQLInputValue[]): number => Number(db.prepare(sql).run(...p).changes);
  const tx = <T>(fn: () => T): T => {
    if (closed) throw new Error('tracker store is closed');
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
  };
  // Seqs per alias are contiguous (rows are only ever removed from the oldest end), so deleting every
  // seq <= newest - max leaves exactly the newest `max` rows.
  const trim = (alias: string, max: number): number =>
    run(
      'DELETE FROM tracker_history WHERE server_alias = ? AND seq <= ' +
        '(SELECT COALESCE(MAX(seq), 0) FROM tracker_history WHERE server_alias = ?) - ?',
      alias,
      alias,
      max,
    );

  const parse = (r: Row): TrackerHistoryRow => {
    const body = JSON.parse(r['row_json'] as string) as Omit<TrackerHistoryRow, 'serverAlias' | 'seq' | 'atMs' | 'kind'>;
    return { serverAlias: r['server_alias'] as string, seq: Number(r['seq']), atMs: Number(r['at_ms']), kind: r['kind'] as TrackerHistoryRow['kind'], ...body };
  };

  return {
    appendHistory: (alias, row) =>
      guard(() => {
        validate(alias, row);
        const stored = tx(() => {
          const seq = Number(one('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM tracker_history WHERE server_alias = ?', alias)?.['n']);
          const { serverAlias: _a, seq: _s, atMs: _t, kind: _k, ...body } = toRow(alias, seq, row);
          run(
            'INSERT INTO tracker_history (server_alias, seq, at_ms, kind, row_json) VALUES (?, ?, ?, ?, ?)',
            alias,
            seq,
            row.atMs,
            row.kind,
            JSON.stringify(body),
          );
          if (row.kind === 'change') {
            run(
              'INSERT INTO tracker_snapshot (server_alias, snapshot_json) VALUES (?, ?) ' +
                'ON CONFLICT (server_alias) DO UPDATE SET snapshot_json = excluded.snapshot_json',
              alias,
              JSON.stringify(row.snapshot ?? []),
            );
          }
          trim(alias, cap);
          return toRow(alias, seq, row);
        });
        return stored;
      }),
    lastSnapshot: (alias) =>
      guard(() => {
        if (closed) return undefined;
        const r = one('SELECT snapshot_json FROM tracker_snapshot WHERE server_alias = ?', alias);
        return r === undefined ? undefined : (JSON.parse(r['snapshot_json'] as string) as TrackerSnapshotEntry[]);
      }),
    trimHistory: (alias, max) =>
      guard(() => {
        if (!Number.isSafeInteger(max) || max < 1) throw new RangeError('max must be a positive integer');
        return tx(() => trim(alias, max));
      }),
    listHistory: (alias, limit) =>
      guard(() => {
        const n = Math.max(0, Math.floor(limit));
        if (closed || n === 0) return [];
        const rows =
          alias === undefined
            ? all('SELECT * FROM tracker_history ORDER BY at_ms DESC, server_alias ASC, seq DESC LIMIT ?', n)
            : all('SELECT * FROM tracker_history WHERE server_alias = ? ORDER BY at_ms DESC, seq DESC LIMIT ?', alias, n);
        return rows.map(parse);
      }),
    close: () =>
      guard(() => {
        if (closed) return;
        closed = true;
        db.close();
      }),
  };
}
