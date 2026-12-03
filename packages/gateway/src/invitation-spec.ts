/**
 * Invitation input parsers and the invite-then-narrow sequence, shared by the CLI and the console
 * so the two cannot drift. Messages never echo argument values.
 */
import type { ArgConstraint, Authority, InviteSpec, Invitation, NarrowSpec } from '@uninvited/authority';

/** The root private key type, taken from the Authority API (the gateway never names the Biscuit package). */
type RootKey = Parameters<Authority['invite']>[0];

/** Bad user input; the CLI maps it to exit 2. */
export class SpecInputError extends Error {}


const TOOL_KEY_RE = /^([a-z][a-z0-9]{0,15})(?:__|\/)([A-Za-z0-9_.-]{1,100})$/;

/** Accepts `alias/tool` or `alias__tool`; always returns the canonical `alias__tool` form. */
export function normalizeToolKey(raw: string): string {
  const m = typeof raw === 'string' ? TOOL_KEY_RE.exec(raw) : null;
  if (m === null) throw new SpecInputError('tools_invalid');
  return `${m[1]}__${m[2]}`;
}

export type RuleSpec = {
  argConstraints?: ArgConstraint[];
  window?: { startMinute: number; endMinute: number };
  maxCalls?: number;
  once?: boolean;
};

const ARG_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
// eslint-disable-next-line no-control-regex
const ARG_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;

/** Splits `name=value` at the first `=`. Messages never echo the value. */
export function parseNameValue(flag: string, text: string): [string, string] {
  const i = text.indexOf('=');
  const name = i < 0 ? '' : text.slice(0, i);
  const value = i < 0 ? '' : text.slice(i + 1);
  if (!ARG_NAME_RE.test(name)) throw new SpecInputError(`${flag} must look like name=value with a name of letters, digits, and _`);
  if (value.length === 0 || value.length > 1024 || ARG_CONTROL_RE.test(value) || value.toLowerCase().startsWith('ed25519/')) {
    throw new SpecInputError(`${flag} has an invalid value`);
  }
  return [name, value];
}

export function parseArgConstraints(exact: readonly string[], suffixes: readonly string[]): ArgConstraint[] | undefined {
  const byName = new Map<string, { oneOf?: string[]; suffix?: string }>();
  for (const text of exact) {
    const [name, value] = parseNameValue('--arg', text);
    const entry = byName.get(name) ?? {};
    entry.oneOf = [...(entry.oneOf ?? []), ...(entry.oneOf?.includes(value) ? [] : [value])];
    byName.set(name, entry);
  }
  for (const text of suffixes) {
    const [name, value] = parseNameValue('--arg-suffix', text);
    const entry = byName.get(name) ?? {};
    if (entry.suffix !== undefined) throw new SpecInputError('--arg-suffix given twice for the same argument');
    entry.suffix = value;
    byName.set(name, entry);
  }
  if (byName.size === 0) return undefined;
  if (byName.size > 16) throw new SpecInputError('too many argument constraints (at most 16)');
  return [...byName].map(([arg, c]) => ({ arg, ...c }));
}

export function parseWindow(text: string): { startMinute: number; endMinute: number } {
  const m = /^([01][0-9]|2[0-3]):([0-5][0-9])-([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(text);
  if (m === null) throw new SpecInputError('--window must look like HH:MM-HH:MM (UTC, 00:00 to 23:59)');
  const startMinute = Number(m[1]) * 60 + Number(m[2]);
  const endMinute = Number(m[3]) * 60 + Number(m[4]);
  if (startMinute === endMinute) throw new SpecInputError('--window start and end must differ');
  return { startMinute, endMinute };
}

export function parseMaxCalls(text: string): number {
  if (!/^[1-9][0-9]{0,15}$/.test(text) || !Number.isSafeInteger(Number(text))) {
    throw new SpecInputError('--max-calls must be a positive integer');
  }
  return Number(text);
}

export function parseExpires(text: string, now: Date): Date {
  const m = /^([1-9][0-9]*)([smhd])$/.exec(text);
  if (m === null) throw new SpecInputError('--expires must look like 30s, 15m, 1h, or 7d');
  const unit = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as 's' | 'm' | 'h' | 'd'];
  const ms = Number(m[1]) * unit;
  if (!Number.isSafeInteger(ms) || ms > 366 * 86_400_000) throw new SpecInputError('--expires is too far ahead (at most 365d)');
  return new Date(now.getTime() + ms);
}

export function parseFingerprintPairs(values: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const v of values) {
    const i = v.indexOf('=');
    if (i <= 0) throw new SpecInputError('--fingerprint must look like alias__tool=sha256:<hex>');
    out[v.slice(0, i)] = v.slice(i + 1);
  }
  return out;
}

/**
 * Mints a root invitation. InviteSpec has no rule fields, so rules go in a first narrowing block.
 */
export function buildInvitation(authority: Authority, privateKey: RootKey, spec: InviteSpec, rules: RuleSpec = {}): Invitation {
  const token = authority.invite(privateKey, spec);
  return Object.keys(rules).length > 0 ? authority.narrow(token, rules satisfies NarrowSpec) : token;
}

