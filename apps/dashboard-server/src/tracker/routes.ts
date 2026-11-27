import type { FieldChange } from '@uninvited/core';
import type { TrackerHistoryRow } from '@uninvited/gateway/hosted';

/** Render functions for `/tracker` and `/tracker.rss`. Mounting is done elsewhere. Pure and synchronous. */

export const TRACKER_CSS_PATH = '/tracker.css';
export const MAX_PAGE_SERVERS = 20;
export const MAX_PAGE_ROWS_PER_SERVER = 200;
export const MAX_RSS_ITEMS = 200;
/** Longest rendered value in a field diff, in characters. */
export const MAX_VALUE_CHARS = 200;

export const UNVERIFIED_NOTE =
  'The tracker does not verify that a listed server permits unauthenticated tools/list. A server that refuses is recorded as unreachable.';
export const EMPTY_NOTE =
  'The tracker is disabled: its operator-configured server list ships empty, so no server is polled and no history exists.';

/** Static stylesheet for the page. CSP is `style-src 'self'`, so the page links this file and has no inline style. */
export const TRACKER_CSS = `body { font: 16px/1.5 system-ui, sans-serif; margin: 0 auto; max-width: 56rem; padding: 1rem; color: #1a1a1a; background: #fff; }
h1, h2 { line-height: 1.2; }
.note { color: #444; border-left: 4px solid #888; padding: 0.25rem 0.75rem; }
.entry { border-top: 1px solid #ccc; padding: 0.5rem 0; }
.entry time { font-weight: 600; }
.kind-unreachable { color: #8a1c1c; }
code, pre { font-family: ui-monospace, Consolas, monospace; font-size: 0.9em; overflow-wrap: anywhere; white-space: pre-wrap; }
ul { margin: 0.25rem 0; padding-left: 1.25rem; }
`;

// eslint-disable-next-line no-control-regex
const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

/** Escapes text for HTML text and attribute values and for XML. Also drops characters XML 1.0 forbids. */
export function escapeMarkup(value: string): string {
  return value
    .replace(XML_INVALID, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clip(text: string): string {
  return text.length > MAX_VALUE_CHARS ? `${text.slice(0, MAX_VALUE_CHARS)}...` : text;
}

function showValue(value: unknown): string {
  if (value === undefined) return '(absent)';
  let text: string;
  try {
    text = typeof value === 'string' ? JSON.stringify(value) : (JSON.stringify(value) ?? String(value));
  } catch {
    text = '(unprintable)';
  }
  return clip(text);
}

/** The same `~ field: before -> after` shape the CLI's `changeLines` prints. */
export function fieldChangeLine(c: FieldChange): string {
  return `~ ${c.field}: ${showValue(c.before)} -> ${showValue(c.after)}`;
}

function isoTime(atMs: number): string {
  return Number.isFinite(atMs) && Math.abs(atMs) <= 8.64e15 ? new Date(atMs).toISOString() : 'unknown time';
}

/** Plain-text lines describing one row, shared by the page and the feed. Values are not yet escaped. */
export function describeRow(row: TrackerHistoryRow): string[] {
  if (row.kind === 'unreachable') return [`unreachable${row.detail !== undefined ? `: ${clip(row.detail)}` : ''}`];
  const lines: string[] = [];
  for (const n of row.toolsAdded) lines.push(`+ added: ${clip(n)}`);
  for (const n of row.toolsRemoved) lines.push(`- removed: ${clip(n)}`);
  for (const t of row.toolsChanged) {
    lines.push(`~ changed: ${clip(t.name)}`);
    for (const c of t.diff) lines.push(`  ${fieldChangeLine(c)}`);
  }
  return lines;
}

const newestFirst = (a: TrackerHistoryRow, b: TrackerHistoryRow): number =>
  b.atMs - a.atMs || (a.serverAlias < b.serverAlias ? -1 : a.serverAlias > b.serverAlias ? 1 : 0) || b.seq - a.seq;

function renderRowHtml(row: TrackerHistoryRow): string {
  const lines = describeRow(row);
  const body =
    lines.length === 0
      ? '<p>No tool differences recorded.</p>'
      : `<pre>${lines.map((l) => escapeMarkup(l)).join('\n')}</pre>`;
  return (
    `<li class="entry kind-${row.kind === 'unreachable' ? 'unreachable' : 'change'}">` +
    `<time>${escapeMarkup(isoTime(row.atMs))}</time> ${row.kind === 'unreachable' ? 'Unreachable' : 'Change'}${body}</li>`
  );
}

export interface TrackedServerView {
  alias: string;
}

/**
 * Server-rendered `/tracker` page. With no servers it states that the list ships empty. Rows per server
 * and server count are bounded. History is accepted as a Map or a plain record keyed by alias.
 */
export function renderTrackerPage(
  servers: readonly TrackedServerView[],
  historyByAlias: ReadonlyMap<string, readonly TrackerHistoryRow[]> | Readonly<Record<string, readonly TrackerHistoryRow[]>>,
): string {
  const rowsFor = (alias: string): readonly TrackerHistoryRow[] =>
    (historyByAlias instanceof Map ? historyByAlias.get(alias) : Object.hasOwn(historyByAlias, alias) ? (historyByAlias as Record<string, readonly TrackerHistoryRow[]>)[alias] : undefined) ?? [];
  const sections =
    servers.length === 0
      ? `<p class="note">${escapeMarkup(EMPTY_NOTE)}</p>`
      : servers
          .slice(0, MAX_PAGE_SERVERS)
          .map((s) => {
            const rows = [...rowsFor(s.alias)].sort(newestFirst).slice(0, MAX_PAGE_ROWS_PER_SERVER);
            const list = rows.length === 0 ? '<p>No history recorded yet.</p>' : `<ul>${rows.map(renderRowHtml).join('')}</ul>`;
            return `<section><h2>${escapeMarkup(s.alias)}</h2>${list}</section>`;
          })
          .join('\n');
  return (
    '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>UnInvited tracker</title>' +
    `<link rel="stylesheet" href="${TRACKER_CSS_PATH}">` +
    '<link rel="alternate" type="application/rss+xml" title="UnInvited tracker" href="/tracker.rss">' +
    '</head><body><main><h1>UnInvited tracker</h1>' +
    `<p class="note">${escapeMarkup(UNVERIFIED_NOTE)}</p>\n${sections}\n` +
    '<p><a href="/tracker.rss">RSS feed</a></p></main></body></html>\n'
  );
}

export interface RssOptions {
  /** Origin used to build absolute links, for example `https://example.org`. No trailing slash needed. */
  baseUrl?: string;
}

/** Hand-built RSS 2.0, newest first, at most `MAX_RSS_ITEMS` items. An empty list gives a valid empty channel. */
export function renderTrackerRss(rows: readonly TrackerHistoryRow[], options: RssOptions = {}): string {
  const base = (options.baseUrl ?? '').replace(/\/+$/, '');
  const link = escapeMarkup(`${base}/tracker`);
  const items = [...rows]
    .sort(newestFirst)
    .slice(0, MAX_RSS_ITEMS)
    .map((row) => {
      const lines = describeRow(row);
      const title = row.kind === 'unreachable' ? `${row.serverAlias}: unreachable` : `${row.serverAlias}: tool changes`;
      const pub = Number.isFinite(row.atMs) && Math.abs(row.atMs) <= 8.64e15 ? `<pubDate>${new Date(row.atMs).toUTCString()}</pubDate>` : '';
      return (
        `<item><title>${escapeMarkup(title)}</title><link>${link}</link>` +
        `<guid isPermaLink="false">${escapeMarkup(`${row.serverAlias}#${row.seq}`)}</guid>${pub}` +
        `<description>${escapeMarkup(lines.join('\n'))}</description></item>`
      );
    });
  const description = rows.length === 0 ? `${EMPTY_NOTE} ${UNVERIFIED_NOTE}` : UNVERIFIED_NOTE;
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel>' +
    `<title>UnInvited tracker</title><link>${link}</link><description>${escapeMarkup(description)}</description>` +
    `${items.join('')}</channel></rss>\n`
  );
}
