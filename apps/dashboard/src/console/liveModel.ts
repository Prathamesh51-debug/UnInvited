import type { AuditRow, LiveEvent } from '@uninvited/gateway/console-types';

/** Most notes the view keeps in memory. Older ones are dropped first. */
export const MAX_NOTES = 200;
/** Most notes drawn on the corkboard; the table below lists all kept notes. */
export const BOARD_NOTES = 12;
/** A stream frame larger than this is dropped, so a bad relay cannot grow memory. */
export const MAX_FRAME_CHARS = 16 * 1024;

export type Tone = 'allow' | 'deny' | 'info';

export interface Note {
  id: number;
  source: 'live' | 'history';
  kind: string;
  ts: string;
  alias?: string;
  tool?: string;
  reason?: string;
  tone: Tone;
}

export interface Filters {
  kind: string;
  tool: string;
  server: string;
}

export const NO_FILTERS: Filters = { kind: '', tool: '', server: '' };

const DENY_KINDS = new Set(['call_denied', 'tool_quarantined', 'upstream_failed', 'approval_denied']);
const ALLOW_KINDS = new Set(['call_allowed', 'upstream_connected', 'invitation_used', 'approval_allowed']);

export function toneOf(kind: string): Tone {
  if (DENY_KINDS.has(kind)) return 'deny';
  if (ALLOW_KINDS.has(kind)) return 'allow';
  return 'info';
}

/** Human label for a kind. Unknown kinds show as received. */
export function kindLabel(kind: string): string {
  return kind.replace(/_/g, ' ');
}

function optional(note: Note, alias?: string, tool?: string, reason?: string): Note {
  if (alias !== undefined && alias !== '') note.alias = alias;
  if (tool !== undefined && tool !== '') note.tool = tool;
  if (reason !== undefined && reason !== '') note.reason = reason;
  return note;
}

export function noteFromLive(e: LiveEvent, id: number): Note {
  return optional({ id, source: 'live', kind: e.kind, ts: e.ts, tone: toneOf(e.kind) }, e.alias, e.tool, e.reason);
}

export function noteFromAudit(row: AuditRow, id: number): Note {
  const kind = row.kind === 'call' ? (row.verdict === 'DENY' ? 'call_denied' : 'call_allowed') : row.kind;
  return optional(
    { id, source: 'history', kind, ts: row.ts, tone: toneOf(kind) },
    row.alias,
    row.tool,
    row.reasons.join(', '),
  );
}

function time(ts: string): number {
  const t = Date.parse(ts);
  return Number.isNaN(t) ? 0 : t;
}

/** Newest first, bounded. The sort is stable, so equal timestamps keep the order they arrived in. */
export function boundNotes(notes: Note[], max: number = MAX_NOTES): Note[] {
  return [...notes].sort((a, b) => time(b.ts) - time(a.ts)).slice(0, max);
}

export function filterNotes(notes: Note[], f: Filters): Note[] {
  return notes.filter(
    (n) =>
      (f.kind === '' || n.kind === f.kind) &&
      (f.tool === '' || n.tool === f.tool) &&
      (f.server === '' || n.alias === f.server),
  );
}

export function distinct(notes: Note[], pick: (n: Note) => string | undefined): string[] {
  const set = new Set<string>();
  for (const n of notes) {
    const v = pick(n);
    if (v !== undefined && v !== '') set.add(v);
  }
  return [...set].sort();
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

/** Keeps only the five relayed fields, and only when they are strings. */
export function parseLiveEvent(json: string): LiveEvent | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const kind = str(o['kind']);
  const ts = str(o['ts']);
  if (kind === undefined || ts === undefined) return null;
  const e: LiveEvent = { kind, ts };
  const alias = str(o['alias']);
  const tool = str(o['tool']);
  const reason = str(o['reason']);
  if (alias !== undefined) e.alias = alias;
  if (tool !== undefined) e.tool = tool;
  if (reason !== undefined) e.reason = reason;
  return e;
}

/**
 * Incremental server-sent-events parser. Feed it text chunks; it returns the `data:` payloads of
 * every complete frame. Oversized frames are dropped.
 */
export function createFrameParser(): (chunk: string) => string[] {
  let buffer = '';
  let skipping = false;
  return (chunk) => {
    buffer += chunk.replace(/\r\n/g, '\n');
    const out: string[] = [];
    for (;;) {
      const end = buffer.indexOf('\n\n');
      if (end === -1) break;
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (skipping) {
        skipping = false;
        continue;
      }
      const data = frame
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).replace(/^ /, ''))
        .join('\n');
      if (data !== '' && data.length <= MAX_FRAME_CHARS) out.push(data);
    }
    if (buffer.length > MAX_FRAME_CHARS) {
      buffer = '';
      skipping = true;
    }
    return out;
  };
}
