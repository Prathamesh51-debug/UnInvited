// Task scope derivation. Pure: no clock, environment, or file access. It turns the paths a spec
// task names into a sorted set of directory prefixes, and rejects (never rewrites) anything that
// could leave the workspace or touch a protected directory.

import { MAX_RESOURCE_LENGTH, MAX_RESOURCE_PREFIXES, normalizePrefix } from '@uninvited/authority';

export type RejectReason =
  | 'not_relative'
  | 'invalid_path'
  | 'protected'
  | 'covers_protected'
  | 'root_file'
  | 'not_a_path';

export interface TaskScope {
  prefixes: string[];
  source: 'task' | 'packages' | 'none';
  rejected: Array<{ text: string; reason: RejectReason }>;
  truncated: boolean;
}

export const BASELINE_PREFIXES = ['/docs/kiro-journal/'] as const;
export const PROTECTED_PREFIXES = ['/.kiro/settings/', '/.git/', '/.uninvited/'] as const;

const CHECKBOX = /^(\s*)- \[[ xX~-]\]/;
const HEADING = /^#/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const FILE_LAST_SEGMENT = /\.[A-Za-z0-9]{1,8}$/;
const LOOKS_LIKE_PATH = /[/\\]|[A-Za-z0-9_-]\.[A-Za-z][A-Za-z0-9]{0,7}$/;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}

function indentOf(line: string): number {
  return (CHECKBOX.exec(line)?.[1] ?? '').length;
}

function blockRange(lines: string[], taskId: string): [number, number] | undefined {
  const head = new RegExp(`^\\s*- \\[[ xX~-]\\]\\s+${escapeRegExp(taskId)}\\.?(?:\\s|$)`);
  const start = lines.findIndex((l) => head.test(l));
  if (start < 0) return undefined;
  const indent = indentOf(lines[start] ?? '');
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end] ?? '';
    if (HEADING.test(line)) break;
    if (CHECKBOX.test(line) && indentOf(line) <= indent) break;
    end++;
  }
  return [start, end];
}

export function extractTaskBlock(tasksText: string, taskId: string): string | undefined {
  if (taskId.trim() === '') return undefined;
  const lines = splitLines(tasksText);
  const range = blockRange(lines, taskId);
  if (range === undefined) return undefined;
  return lines.slice(range[0], range[1]).join('\n');
}

interface Candidate {
  text: string;
  forced: boolean; // taken from a Files/Packages line, so no "looks like a path" filter
}

function backtickTokens(text: string): Candidate[] {
  const out: Candidate[] = [];
  for (const m of text.matchAll(/`([^`\n]+)`/g)) {
    const t = (m[1] ?? '').trim();
    if (LOOKS_LIKE_PATH.test(t) || t.includes('*')) out.push({ text: t, forced: false });
  }
  return out;
}

function listItems(lines: string[], marker: string): Candidate[] {
  const out: Candidate[] = [];
  for (const line of lines) {
    const i = line.indexOf(marker);
    if (i < 0) continue;
    let rest = line.slice(i + marker.length).trim();
    rest = rest.replace(/^_+/, '').replace(/_+$/, '');
    for (const item of rest.split(',')) {
      let t = item.trim();
      if (t.startsWith('`') && t.endsWith('`') && t.length >= 2) t = t.slice(1, -1).trim();
      if (t !== '') out.push({ text: t, forced: true });
    }
  }
  return out;
}

function specLevelLines(lines: string[]): string[] {
  const out: string[] = [];
  let inBlock = false;
  for (const line of lines) {
    if (HEADING.test(line)) inBlock = false;
    else if (CHECKBOX.test(line)) inBlock = true;
    if (!inBlock) out.push(line);
  }
  return out;
}

type Resolved = { prefix: string } | { reason: RejectReason };

function resolveOne(raw: string): Resolved {
  let text = raw.trim();
  if (text === '' || / /.test(text) || text.includes('://') || /^[@-]/.test(text)) {
    return { reason: 'not_a_path' };
  }
  let directory = false;
  if (text.includes('*')) {
    const m = /^(.*\/)\*{1,2}$/.exec(text.replace(/\\/g, '/'));
    if (m === null || (m[1] ?? '').includes('*')) return { reason: 'not_a_path' };
    text = m[1] ?? '';
    directory = true;
  }
  if (CONTROL.test(text) || text.length > MAX_RESOURCE_LENGTH) return { reason: 'invalid_path' };
  text = text.replace(/\\/g, '/');
  if (text.startsWith('./')) text = text.slice(2);
  if (text.startsWith('/') || /^[A-Za-z]:/.test(text)) return { reason: 'not_relative' };
  if (text.includes('%') || text.includes(':')) return { reason: 'invalid_path' };
  if (text.endsWith('/')) directory = true;
  const segments = (directory ? text.slice(0, -1) : text).split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return { reason: 'invalid_path' };
  const last = segments[segments.length - 1] ?? '';
  let dirSegments = segments;
  if (!directory && FILE_LAST_SEGMENT.test(last)) {
    dirSegments = segments.slice(0, -1);
    if (dirSegments.length === 0) return { reason: 'root_file' };
  }
  const prefix = `/${dirSegments.join('/')}/`;
  if (prefix === '/' || !normalizePrefix(prefix).ok) return { reason: 'invalid_path' };
  const lower = prefix.toLowerCase();
  for (const p of PROTECTED_PREFIXES) {
    if (lower.startsWith(p)) return { reason: 'protected' };
    if (p.startsWith(lower)) return { reason: 'covers_protected' };
  }
  return { prefix };
}

function resolveAll(
  cands: Candidate[],
  rejected: TaskScope['rejected'],
): Set<string> {
  const prefixes = new Set<string>();
  const seen = new Set<string>();
  for (const c of cands) {
    const r = resolveOne(c.text);
    if ('prefix' in r) {
      prefixes.add(r.prefix);
      continue;
    }
    const key = `${r.reason}\u0000${c.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rejected.push({ text: c.text, reason: r.reason });
  }
  return prefixes;
}

function minimize(set: Iterable<string>): string[] {
  const sorted = [...new Set(set)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const out: string[] = [];
  for (const p of sorted) {
    if (!out.some((k) => p.startsWith(k))) out.push(p);
  }
  return out;
}

export function deriveTaskScope(tasksText: string, taskId: string): TaskScope {
  const rejected: TaskScope['rejected'] = [];
  const empty: TaskScope = { prefixes: [], source: 'none', rejected, truncated: false };
  const lines = splitLines(tasksText);
  const range = typeof taskId === 'string' && taskId.trim() !== '' ? blockRange(lines, taskId) : undefined;
  if (range === undefined) return empty;
  const blockLines = lines.slice(range[0], range[1]);

  let source: TaskScope['source'] = 'task';
  let found = resolveAll(
    [...backtickTokens(blockLines.join('\n')), ...listItems(blockLines, '_Files:')],
    rejected,
  );
  if (found.size === 0) {
    const spec = specLevelLines(lines);
    found = resolveAll(
      [...backtickTokens(spec.filter((l) => l.includes('_Packages:')).join('\n')), ...listItems(spec, '_Packages:')],
      rejected,
    );
    source = 'packages';
  }
  if (found.size === 0) return { ...empty, rejected };

  for (const b of BASELINE_PREFIXES) found.add(b);
  const all = minimize(found);
  let truncated = false;
  while (all.length > MAX_RESOURCE_PREFIXES) {
    let idx = -1;
    for (let i = all.length - 1; i >= 0; i--) {
      const p = all[i] ?? '';
      if (!BASELINE_PREFIXES.some((b) => b.startsWith(p))) {
        idx = i;
        break;
      }
    }
    if (idx < 0) break;
    all.splice(idx, 1);
    truncated = true;
  }
  return { prefixes: all, source, rejected, truncated };
}
