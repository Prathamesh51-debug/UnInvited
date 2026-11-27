// Pending record builder, preview redaction, request ids, and request keys (spec human-approval).
// A record carries argument NAMES only. Values appear only in the opt-in redacted preview.
import { createHmac, randomBytes } from 'node:crypto';
import { canonicalize, CanonicalizeError } from '@uninvited/core';
import type { CallContext } from '../decision.js';
import type { ApprovalRule, ApprovalSettings, PendingRecord } from './types.js';
import { APPROVAL_LIMITS } from './types.js';

const NAME_OK = /^[A-Za-z0-9_.-]{1,64}$/;
/** Argument names that usually hold credentials: their values show a length only. */
const SECRET_NAME = /pass|secret|token|key|auth|cred|cookie|session|bearer|signature|private|otp|pin$/i;
/** One run of base64, base64url, or hex characters, 16 or longer, with no whitespace. */
const TOKEN_LIKE = /^[A-Za-z0-9+/=_.~-]{16,}$/;
const KNOWN_PREFIX = /^(sk-|pk-|ghp_|gho_|ghs_|github_pat_|xox[abprs]-|AKIA|ASIA|eyJ|Bearer\s|Basic\s)/i;
const LONG_STRING = 64;
const PREVIEW_VALUE_CHARS = 40;

/** 128 bits from the system CSPRNG, as 32 hex characters. */
export function newRequestId(): string {
  return randomBytes(APPROVAL_LIMITS.idBits / 8).toString('hex');
}

function isPlain(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function typeName(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

/** Top-level own argument names that pass the name filter, sorted, at most 32. */
export function argNamesOf(args: unknown): string[] {
  if (!isPlain(args)) return [];
  return Object.keys(args)
    .filter((n) => NAME_OK.test(n))
    .sort()
    .slice(0, APPROVAL_LIMITS.argNames);
}

function previewString(name: string, s: string): string {
  const len = s.length;
  const looksSecret =
    SECRET_NAME.test(name) || len > LONG_STRING || KNOWN_PREFIX.test(s) || TOKEN_LIKE.test(s);
  if (looksSecret || len <= APPROVAL_LIMITS.previewPrefixChars) return `(${len} chars)`;
  const head = Array.from(s)
    .slice(0, APPROVAL_LIMITS.previewPrefixChars)
    .join('')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '?');
  return `${head}… (${len} chars)`.slice(0, PREVIEW_VALUE_CHARS);
}

/**
 * Redacted preview of at most 16 arguments, each value cut to 40 characters. A string shows its
 * first 4 characters and its length; a string that looks secret (by argument name, a known token
 * prefix, a token-like run, or length over 64) or is 4 characters or shorter shows its length only.
 * Other types show the type name. Never returns a full value of more than 4 characters.
 */
export function redactPreview(args: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPlain(args)) return out;
  for (const name of argNamesOf(args).slice(0, APPROVAL_LIMITS.previewArgs)) {
    const v = args[name];
    out[name] = typeof v === 'string' ? previewString(name, v) : typeName(v);
  }
  return out;
}

export interface RequestKeyer {
  /** HMAC-SHA256 of the canonical arguments, 64 hex characters. */
  argsDigest(args: unknown): string;
  /** Alias, tool, fingerprint, resource, and the arguments digest, joined unambiguously. */
  keyOf(ctx: CallContext, resource: string | undefined): string;
}

/**
 * One keyer per gate. The HMAC key is random, held in memory only, and never exposed, so a digest
 * cannot be turned back into argument values or compared across gates. Arguments that cannot be
 * canonicalized get a fresh random digest, so such a call never matches a grant or a lapsed request.
 */
export function createRequestKeyer(key: Buffer = randomBytes(32)): RequestKeyer {
  const argsDigest = (args: unknown): string => {
    let text: string;
    try {
      text = canonicalize(args);
    } catch (err) {
      if (err instanceof CanonicalizeError) return randomBytes(32).toString('hex');
      throw err;
    }
    return createHmac('sha256', key).update(text, 'utf8').digest('hex');
  };
  return {
    argsDigest,
    keyOf: (ctx, resource) =>
      JSON.stringify([ctx.alias, ctx.tool, ctx.fingerprint ?? '', resource ?? null, argsDigest(ctx.args)]),
  };
}

export interface BuildRecordInput {
  ctx: CallContext;
  rule: ApprovalRule;
  settings: Pick<ApprovalSettings, 'holdMs' | 'graceMs'>;
  scope: string;
  /** Normalized resource of the call, when known. */
  resource: string | undefined;
  nowMs: number;
  argsDigest: string;
  id?: string;
  ownerPid?: number;
}

/** Builds a held record: names only, a resource cut to 256 characters, a preview only if the rule opts in. */
export function buildRecord(i: BuildRecordInput): PendingRecord {
  const rec: PendingRecord = {
    id: i.id ?? newRequestId(),
    scope: i.scope,
    alias: i.ctx.alias,
    tool: i.ctx.tool,
    argNames: argNamesOf(i.ctx.args),
    fingerprint: i.ctx.fingerprint ?? '',
    argsDigest: i.argsDigest,
    state: 'held',
    holdUntilMs: i.nowMs + i.settings.holdMs,
    graceUntilMs: i.nowMs + i.settings.holdMs + i.settings.graceMs,
  };
  if (i.ownerPid !== undefined) rec.ownerPid = i.ownerPid;
  if (i.resource !== undefined) rec.resource = i.resource.slice(0, APPROVAL_LIMITS.resourceChars);
  if (i.rule.preview === true) rec.preview = redactPreview(i.ctx.args);
  return rec;
}
