// Approval settings: parser, printer, rule matcher, resource lookup. Pure; no I/O.
import { normalizePrefix, normalizeResource } from '@uninvited/authority';
import type { ApprovalRule, ApprovalSettings, ApprovalSettingsError } from './types.js';
import { APPROVAL_LIMITS } from './types.js';

export type ParseApprovalResult =
  | { ok: true; settings: ApprovalSettings }
  | { ok: false; error: ApprovalSettingsError };

const TOOL_PATTERN = /^[A-Za-z0-9_-]{1,64}\/([A-Za-z0-9_.-]{1,100}|\*)$/;
const SETTINGS_KEYS = new Set(['rules', 'holdMs', 'graceMs', 'maxPending']);
const RULE_KEYS = new Set(['tool', 'resourcePrefix', 'preview']);

function hasNul(v: unknown, depth = 0): boolean {
  if (typeof v === 'string') return v.includes('\u0000');
  if (depth > 8 || v === null || typeof v !== 'object') return false;
  if (Array.isArray(v)) return v.some((x) => hasNul(x, depth + 1));
  return Object.entries(v).some(([k, x]) => k.includes('\u0000') || hasNul(x, depth + 1));
}

function isPlain(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function num(
  v: unknown,
  b: { min: number; max: number; default: number },
): { ok: true; value: number } | { ok: false; error: ApprovalSettingsError } {
  if (v === undefined) return { ok: true, value: b.default };
  if (typeof v !== 'number' || !Number.isInteger(v) || v < b.min || v > b.max) {
    return { ok: false, error: 'number_out_of_bounds' };
  }
  return { ok: true, value: v };
}

/**
 * Validates untrusted settings (an object, or JSON text). Omitted fields take their defaults.
 * Rejects with a closed error code; never throws.
 */
export function parseApprovalSettings(input: unknown): ParseApprovalResult {
  let raw = input;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return { ok: false, error: 'settings_invalid' };
    }
  }
  if (hasNul(raw)) return { ok: false, error: 'nul_character' };
  if (!isPlain(raw)) return { ok: false, error: 'settings_invalid' };
  for (const k of Object.keys(raw)) if (!SETTINGS_KEYS.has(k)) return { ok: false, error: 'unknown_key' };

  const rawRules = raw['rules'] ?? [];
  if (!Array.isArray(rawRules)) return { ok: false, error: 'settings_invalid' };
  if (rawRules.length > APPROVAL_LIMITS.maxRules) return { ok: false, error: 'too_many_rules' };
  const rules: ApprovalRule[] = [];
  for (const r of rawRules as unknown[]) {
    if (!isPlain(r)) return { ok: false, error: 'settings_invalid' };
    for (const k of Object.keys(r)) if (!RULE_KEYS.has(k)) return { ok: false, error: 'unknown_key' };
    const tool = r['tool'];
    if (typeof tool !== 'string' || !TOOL_PATTERN.test(tool)) return { ok: false, error: 'tool_pattern_invalid' };
    const rule: ApprovalRule = { tool };
    const prefix = r['resourcePrefix'];
    if (prefix !== undefined) {
      if (typeof prefix !== 'string' || !normalizePrefix(prefix).ok) {
        return { ok: false, error: 'resource_prefix_invalid' };
      }
      rule.resourcePrefix = prefix;
    }
    const preview = r['preview'];
    if (preview !== undefined) {
      if (typeof preview !== 'boolean') return { ok: false, error: 'settings_invalid' };
      rule.preview = preview;
    }
    rules.push(rule);
  }

  const holdMs = num(raw['holdMs'], APPROVAL_LIMITS.holdMs);
  if (!holdMs.ok) return holdMs;
  const graceMs = num(raw['graceMs'], APPROVAL_LIMITS.graceMs);
  if (!graceMs.ok) return graceMs;
  const maxPending = num(raw['maxPending'], APPROVAL_LIMITS.maxPending);
  if (!maxPending.ok) return maxPending;
  return {
    ok: true,
    settings: { rules, holdMs: holdMs.value, graceMs: graceMs.value, maxPending: maxPending.value },
  };
}

/** JSON text of valid settings, fixed key order. `parseApprovalSettings` reads it back to equal settings. */
export function printApprovalSettings(s: ApprovalSettings): string {
  return JSON.stringify(settingsObject(s), null, 2);
}

/** Plain-object form used by the printer and by config writers. */
export function settingsObject(s: ApprovalSettings): Record<string, unknown> {
  return {
    rules: s.rules.map((r) => ({
      tool: r.tool,
      ...(r.resourcePrefix === undefined ? {} : { resourcePrefix: r.resourcePrefix }),
      ...(r.preview === undefined ? {} : { preview: r.preview }),
    })),
    holdMs: s.holdMs,
    graceMs: s.graceMs,
    maxPending: s.maxPending,
  };
}

function prefixMatches(prefix: string, resource: string): boolean {
  return resource.startsWith(prefix) || `${resource}/` === prefix;
}

/**
 * First rule that matches. The tool pattern is `alias/tool` or `alias/*`. A rule with a resource
 * prefix matches on whole path segments; an unknown resource (`undefined`) matches it.
 */
export function matchRule(
  rules: readonly ApprovalRule[],
  alias: string,
  tool: string,
  resource: string | undefined,
): ApprovalRule | undefined {
  for (const r of rules) {
    if (r.tool !== `${alias}/${tool}` && r.tool !== `${alias}/*`) continue;
    if (r.resourcePrefix === undefined) return r;
    if (resource === undefined || prefixMatches(r.resourcePrefix, resource)) return r;
  }
  return undefined;
}

/**
 * Normalized resource of a call from the gateway's resource mapping, or undefined when the tool
 * is unmapped, the argument is missing or not a string, or normalization rejects it.
 */
export function resourceOf(
  ctx: { alias: string; tool: string; args: unknown },
  resources: Record<string, Record<string, { arg: string }>>,
): string | undefined {
  if (!Object.hasOwn(resources, ctx.alias)) return undefined;
  const byTool = resources[ctx.alias];
  if (byTool === undefined || !Object.hasOwn(byTool, ctx.tool)) return undefined;
  const arg = byTool[ctx.tool]?.arg;
  if (arg === undefined || !isPlain(ctx.args) || !Object.hasOwn(ctx.args, arg)) return undefined;
  const v = ctx.args[arg];
  if (typeof v !== 'string') return undefined;
  const n = normalizeResource(v);
  return n.ok ? n.path : undefined;
}
