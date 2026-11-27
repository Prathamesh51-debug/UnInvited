import { createHmac, randomBytes } from 'node:crypto';
import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { canonicalize, CanonicalizeError } from '@uninvited/core';
import type { FieldChange, Fingerprint, Verdict } from '@uninvited/core';
import type { ReasonCode } from './decision.js';

export interface AuditDiffEntry {
  field: string;
  before: string;
  after: string;
}

export interface AuditEvent {
  v: 1;
  ts: string;
  kind: 'list' | 'call' | 'method' | 'identity' | 'refresh' | 'approval';
  alias?: string;
  tool?: string;
  verdict?: Verdict;
  reasons: ReasonCode[];
  fingerprint?: Fingerprint;
  argsDigest?: string;
  diff?: AuditDiffEntry[];
  listed?: number;
  hidden?: number;
  /** Authority check detail. Never holds token text. */
  authority?: { verdict: Verdict; reason: ReasonCode; blocks?: number };
  /** Approval request id (128-bit hex). On `approval` lines and on the `call` line of a released call. */
  approvalId?: string;
  /** Set on `approval` lines only. */
  approvalState?: 'requested' | 'allowed' | 'denied' | 'released' | 'lapsed' | 'aborted';
}

export interface AuditSink {
  write(e: AuditEvent): Promise<void>;
}

export const DIFF_VALUE_LIMIT = 200;

function cut(value: unknown): string {
  let text: string;
  try {
    text = value === undefined ? 'undefined' : canonicalize(value);
  } catch {
    text = 'unhashable';
  }
  return text.length > DIFF_VALUE_LIMIT ? text.slice(0, DIFF_VALUE_LIMIT) : text;
}

/** Builds the audit `diff` field: canonical JSON of each value, cut to 200 characters. */
export function buildAuditDiff(changes: readonly FieldChange[]): AuditDiffEntry[] {
  return changes.map((c) => ({ field: c.field, before: cut(c.before), after: cut(c.after) }));
}

/** Appends one JSON line per event. A write failure goes to stderr and never throws. */
export function createFileAuditSink(
  filePath: string,
  append: (p: string, data: string) => Promise<void> = (p, d) => appendFile(p, d, 'utf8'),
): AuditSink {
  return {
    async write(e) {
      try {
        await mkdir(path.dirname(filePath), { recursive: true });
        await append(filePath, `${JSON.stringify(e)}\n`);
      } catch (err) {
        const code = err instanceof Error ? err.name : 'error';
        process.stderr.write(`uninvited: audit write failed (${code})\n`);
      }
    },
  };
}

/** HMAC-SHA256 over canonical args, first 16 hex chars, key random per digester and never stored. */
export function createArgsDigester(): (args: unknown) => string {
  const key = randomBytes(32);
  return (args) => {
    let text: string;
    try {
      text = canonicalize(args);
    } catch (err) {
      if (err instanceof CanonicalizeError) return 'unhashable';
      throw err;
    }
    return createHmac('sha256', key).update(text, 'utf8').digest('hex').slice(0, 16);
  };
}
