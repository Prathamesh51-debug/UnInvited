// Audit history for the console. Reads at most the last 1 MiB of the audit file (never the whole
// file), drops the partial first line and any invalid line, filters, and returns newest first.
import { open, stat } from 'node:fs/promises';
import type { AuditKind, AuditQuery, AuditRow, ToolDiffEntry } from '../types.js';

export const AUDIT_READ_LIMIT = 1024 * 1024;
export const AUDIT_DEFAULT_LIMIT = 200;
export const AUDIT_MAX_LIMIT = 1000;

const KINDS: ReadonlySet<string> = new Set(['list', 'call', 'method', 'identity', 'refresh', 'approval']);

export interface AuditPage {
  rows: AuditRow[];
  /** Byte offset to pass as `cursor` to read the window before this one; absent at the file start. */
  nextCursor?: number;
}

export interface AuditPageQuery extends AuditQuery {
  /** Read the window that ends at this byte offset. Default: the end of the file. */
  cursor?: number;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function toRow(line: string): AuditRow | undefined {
  let o: unknown;
  try {
    o = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof o !== 'object' || o === null || Array.isArray(o)) return undefined;
  const r = o as Record<string, unknown>;
  const ts = str(r['ts']);
  const kind = str(r['kind']);
  if (ts === undefined || kind === undefined || !KINDS.has(kind)) return undefined;
  const reasons = Array.isArray(r['reasons']) ? r['reasons'].filter((x): x is string => typeof x === 'string') : [];
  const row: AuditRow = { ts, kind: kind as AuditKind, reasons };
  const alias = str(r['alias']);
  const tool = str(r['tool']);
  const fp = str(r['fingerprint']);
  if (alias !== undefined) row.alias = alias;
  if (tool !== undefined) row.tool = tool;
  if (fp !== undefined) row.fingerprint = fp;
  if (r['verdict'] === 'ALLOW' || r['verdict'] === 'DENY') row.verdict = r['verdict'];
  if (Array.isArray(r['diff'])) {
    const diff: ToolDiffEntry[] = [];
    for (const d of r['diff']) {
      if (typeof d !== 'object' || d === null) continue;
      const e = d as Record<string, unknown>;
      if (typeof e['field'] === 'string' && typeof e['before'] === 'string' && typeof e['after'] === 'string') {
        diff.push({ field: e['field'], before: e['before'].slice(0, 200), after: e['after'].slice(0, 200) });
      }
    }
    row.diff = diff;
  }
  return row;
}

/** One audit line as a console row, or undefined when it is not a valid row. */
export const auditRowFromLine = toRow;

/** Newest-first rows from one bounded window of the audit file. A missing file is an empty history. */
export async function readAuditPage(file: string, q: AuditPageQuery = {}): Promise<AuditPage> {
  const limit = Math.max(1, Math.min(AUDIT_MAX_LIMIT, Math.floor(q.limit ?? AUDIT_DEFAULT_LIMIT)));
  let fh;
  try {
    fh = await open(file, 'r');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { rows: [] };
    throw e;
  }
  try {
    const size = (await fh.stat()).size;
    const end = Math.max(0, Math.min(size, q.cursor === undefined ? size : Math.floor(q.cursor)));
    const start = Math.max(0, end - AUDIT_READ_LIMIT);
    const buf = Buffer.alloc(end - start);
    let got = 0;
    while (got < buf.length) {
      const { bytesRead } = await fh.read(buf, got, buf.length - got, start + got);
      if (bytesRead === 0) break;
      got += bytesRead;
    }
    let text = buf.subarray(0, got).toString('utf8');
    let windowStart = start;
    if (start > 0) {
      // The first line may be cut by the window: drop it, and let the next cursor begin after it.
      const nl = text.indexOf('\n');
      if (nl < 0) return { rows: [], nextCursor: start };
      windowStart = start + Buffer.byteLength(text.slice(0, nl + 1), 'utf8');
      text = text.slice(nl + 1);
    }
    const rows: AuditRow[] = [];
    const lines = text.split('\n');
    // Byte offset (in the file) where each line starts, so a cut by `limit` can hand back an exact cursor.
    const offsets: number[] = [];
    let at = windowStart;
    for (const l of lines) {
      offsets.push(at);
      at += Buffer.byteLength(l, 'utf8') + 1;
    }
    let cursorAfter = windowStart;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (rows.length >= limit) {
        cursorAfter = offsets[i + 1]!;
        break;
      }
      const line = lines[i]!;
      if (line === '') continue;
      const row = toRow(line);
      if (row === undefined) continue;
      if (q.kind !== undefined && row.kind !== q.kind) continue;
      if (q.tool !== undefined && row.tool !== q.tool) continue;
      if (q.server !== undefined && row.alias !== q.server) continue;
      rows.push(row);
    }
    const page: AuditPage = { rows };
    if (cursorAfter > 0) page.nextCursor = cursorAfter;
    return page;
  } finally {
    await fh.close();
  }
}

/** ConsoleBackend.auditHistory over a file. */
export async function auditHistory(file: string, q: AuditQuery): Promise<AuditRow[]> {
  return (await readAuditPage(file, q)).rows;
}

/** Size of the audit file, or 0 when absent. For callers that want to page. */
export async function auditSize(file: string): Promise<number> {
  try {
    return (await stat(file)).size;
  } catch {
    return 0;
  }
}
