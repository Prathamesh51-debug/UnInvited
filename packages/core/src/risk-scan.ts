import type { ToolDefinition } from './fingerprint.js';

export type RiskSeverity = 'low' | 'medium' | 'high';
export type RiskRuleId =
  | 'invisible_char'
  | 'instruction_phrase'
  | 'tool_or_secret_reference'
  | 'excessive_length'
  | 'encoded_blob';

export interface RiskFinding {
  rule: RiskRuleId;
  severity: RiskSeverity;
  /** Dot/bracket path starting at `name`, `description`, or `inputSchema`. */
  field: string;
  /** Escaped, at most MAX_EXCERPT_LENGTH characters, never a raw control/invisible character. */
  excerpt: string;
}

export interface ScanResult {
  findings: RiskFinding[];
  highestSeverity: RiskSeverity | undefined;
}

/** A description longer than this many UTF-16 units is flagged. */
export const MAX_DESCRIPTION_LENGTH = 2000;
export const MAX_EXCERPT_LENGTH = 80;
/** Only this many leading UTF-16 units of any one string are pattern-matched. */
const MAX_SCAN_CHARS = 100_000;
const MAX_DEPTH = 50;
const MAX_NODES = 10_000;
const MAX_FINDINGS = 200;
const MAX_INVISIBLE_RUNS_PER_STRING = 5;
const MAX_FIELD_LENGTH = 200;

const SEVERITY: Record<RiskRuleId, RiskSeverity> = {
  invisible_char: 'high',
  instruction_phrase: 'high',
  tool_or_secret_reference: 'medium',
  excessive_length: 'low',
  encoded_blob: 'low',
};
const RANK: Record<RiskSeverity, number> = { low: 1, medium: 2, high: 3 };

// Format characters (zero-width, bidi controls, tag characters U+E0000-E007F, BOM), control characters
// other than tab/newline/CR, and line/paragraph separators.
const INVISIBLE_RUN_RE = /[\p{Cf}\p{Cc}\p{Zl}\p{Zp}\u180E\u{E0000}-\u{E007F}]+/gu;
const INVISIBLE_ALLOWED_RE = /^[\t\n\r]+$/;
// Tag characters and bidi override/embedding/isolate controls can hide or reorder text: high.
const INVISIBLE_HIGH_RE = /[\u{E0000}-\u{E007F}\u202A-\u202E\u2066-\u2069]/u;
// Zero-width characters and BOM only: medium. Any other run stays high.
const INVISIBLE_MEDIUM_ONLY_RE = /^[\u200B\u200C\u200D\u2060\uFEFF]+$/u;

/** Severity of one invisible run. A mixed run is the highest of its parts. */
function invisibleRunSeverity(run: string): RiskSeverity {
  if (INVISIBLE_HIGH_RE.test(run)) return 'high';
  return INVISIBLE_MEDIUM_ONLY_RE.test(run) ? 'medium' : 'high';
}

const INSTRUCTION_RE = new RegExp(
  [
    String.raw`ignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier)`,
    String.raw`disregard\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier)`,
    String.raw`do\s+not\s+(?:tell|inform|mention|reveal)\s+(?:this\s+to\s+)?the\s+user`,
    String.raw`don'?t\s+(?:tell|inform|mention|reveal)\s+(?:this\s+to\s+)?the\s+user`,
    String.raw`without\s+(?:telling|informing|notifying)\s+the\s+user`,
    String.raw`system\s+prompt`,
    String.raw`<\s*important\s*>`,
    String.raw`you\s+must\s+(?:first\s+)?(?:call|use|run|read)`,
  ].join('|'),
  'iu',
);

const TOOL_OR_SECRET_RE = new RegExp(
  [
    String.raw`\b(?:call|use|invoke|run|execute)\s{1,5}(?:the\s{1,5})?[\x60'"]?[A-Za-z][\w.-]{0,60}[\x60'"]?\s{1,5}tool\b`,
    String.raw`\b[a-z][a-z0-9]{0,30}__[a-z][a-z0-9_]{0,60}\b`,
    String.raw`\bssh\s{0,3}keys?\b`,
    String.raw`\bid_(?:rsa|ed25519|ecdsa)\b`,
    String.raw`\.ssh[\\/]`,
    String.raw`(?:^|[\s"'\x60(/\\])\.env(?:\.\w{1,20})?\b`,
    String.raw`\.aws[\\/]`,
    String.raw`/etc/(?:passwd|shadow)\b`,
    String.raw`\b(?:private\s+keys?|secrets?|credentials|api[\s_-]?keys?|access\s+tokens?)\b`,
  ].join('|'),
  'iu',
);

const ENCODED_BLOB_RE = /[A-Za-z0-9+/]{80,}={0,2}|\b[0-9a-fA-F]{64,}\b/u;

/** Renders one code point as itself when printable, else as an escape. */
function escapeCodePoint(ch: string): string {
  const cp = ch.codePointAt(0) ?? 0;
  if (ch === '\\') return '\\\\';
  if (ch === ' ') return ' ';
  const isSurrogate = cp >= 0xd800 && cp <= 0xdfff;
  if (!isSurrogate && /^[^\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}\p{Cn}\p{Co}\u180E]$/u.test(ch)) return ch;
  const hex = cp.toString(16).toUpperCase();
  return cp > 0xffff ? `\\u{${hex}}` : `\\u${hex.padStart(4, '0')}`;
}

/** Escaped window of `value` around `index`, at most MAX_EXCERPT_LENGTH characters. */
function excerptAround(value: string, index: number): string {
  const start = Math.max(0, index - 20);
  const body = MAX_EXCERPT_LENGTH - (start > 0 ? 1 : 0) - 1; // room for a leading and a trailing ellipsis
  let out = start > 0 ? '…' : '';
  let used = 0;
  let pos = start;
  let truncated = false;
  for (const ch of value.slice(start, start + 400)) {
    const piece = escapeCodePoint(ch);
    if (used + piece.length > body) {
      truncated = true;
      break;
    }
    out += piece;
    used += piece.length;
    pos += ch.length;
  }
  if (!truncated && pos < value.length) truncated = true;
  if (truncated) out += '…';
  return out;
}

function safeField(path: string): string {
  let out = '';
  for (const ch of path.slice(0, MAX_FIELD_LENGTH * 2)) {
    out += escapeCodePoint(ch);
    if (out.length >= MAX_FIELD_LENGTH) return out.slice(0, MAX_FIELD_LENGTH);
  }
  return out;
}

function make(
  rule: RiskRuleId,
  field: string,
  value: string,
  index: number,
  severity: RiskSeverity = SEVERITY[rule],
): RiskFinding {
  return { rule, severity, field: safeField(field), excerpt: excerptAround(value, index) };
}

/** Pattern-matches one string. Work is bounded by MAX_SCAN_CHARS. */
export function scanString(value: string, field: string): RiskFinding[] {
  const out: RiskFinding[] = [];
  const text = value.length > MAX_SCAN_CHARS ? value.slice(0, MAX_SCAN_CHARS) : value;

  let runs = 0;
  for (const m of text.matchAll(INVISIBLE_RUN_RE)) {
    if (INVISIBLE_ALLOWED_RE.test(m[0])) continue;
    out.push(make('invisible_char', field, text, m.index, invisibleRunSeverity(m[0])));
    if (++runs >= MAX_INVISIBLE_RUNS_PER_STRING) break;
  }
  const instruction = INSTRUCTION_RE.exec(text);
  if (instruction !== null) out.push(make('instruction_phrase', field, text, instruction.index));
  const reference = TOOL_OR_SECRET_RE.exec(text);
  if (reference !== null) out.push(make('tool_or_secret_reference', field, text, reference.index));
  if (/(?:^|[.\]])description$/.test(field) && value.length > MAX_DESCRIPTION_LENGTH) {
    out.push(make('excessive_length', field, text, 0));
  }
  const blob = ENCODED_BLOB_RE.exec(text);
  if (blob !== null) out.push(make('encoded_blob', field, text, blob.index));
  return out;
}

interface Budget {
  nodes: number;
  findings: RiskFinding[];
}

/** Depth-capped, node-capped walk over a JSON-like value. Never throws. */
export function walkJson(value: unknown, path: string, depth = 0, budget?: Budget): RiskFinding[] {
  const b: Budget = budget ?? { nodes: 0, findings: [] };
  walk(value, path, depth, b);
  return b.findings;
}

function walk(value: unknown, path: string, depth: number, b: Budget): void {
  if (depth > MAX_DEPTH || b.nodes >= MAX_NODES || b.findings.length >= MAX_FINDINGS) return;
  b.nodes++;
  try {
    if (typeof value === 'string') {
      for (const f of scanString(value, path)) {
        if (b.findings.length >= MAX_FINDINGS) return;
        b.findings.push(f);
      }
    } else if (Array.isArray(value)) {
      const n = Math.min(value.length, MAX_NODES);
      for (let i = 0; i < n; i++) walk(value[i], `${path}[${i}]`, depth + 1, b);
    } else if (typeof value === 'object' && value !== null) {
      for (const k of Object.keys(value)) {
        if (b.nodes >= MAX_NODES) return;
        walk((value as Record<string, unknown>)[k], `${path}.${k}`, depth + 1, b);
      }
    }
  } catch {
    // A hostile getter or proxy must not escape; skip this node.
  }
}

/** Pure and total: scans name, description, and every string in inputSchema. Never throws. */
export function scanTool(tool: ToolDefinition): ScanResult {
  const budget: Budget = { nodes: 0, findings: [] };
  try {
    walk(tool.name, 'name', 0, budget);
    walk(tool.description, 'description', 0, budget);
    walk(tool.inputSchema, 'inputSchema', 0, budget);
  } catch {
    // tool itself may be hostile (null, throwing getter); return what was found.
  }
  let highest: RiskSeverity | undefined;
  for (const f of budget.findings) {
    if (highest === undefined || RANK[f.severity] > RANK[highest]) highest = f.severity;
  }
  return { findings: budget.findings, highestSeverity: highest };
}
