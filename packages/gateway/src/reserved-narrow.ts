// The reserved gateway tool `uninvited__narrow`: an agent narrows its own invitation in-band.
// Attenuation only. It never mints from the root key, never reaches an upstream, and the invitation
// text exists only in the returned value (never in an event, audit line, or error).
import type { Authority, NarrowSpec } from '@uninvited/authority';
import { MAX_TOKEN_BYTES, spendBudgets } from './authority-check.js';
import type { CallContext, ReasonCode } from './decision.js';
import { parseArgConstraints, parseExpires, parseMaxCalls, parseWindow, SpecInputError } from './invitation-spec.js';
import type { RevocationStore } from './revocation-store.js';
import type { UsageStore } from './usage-store.js';

export const NARROW_TOOL = 'uninvited__narrow';

/** One argument rule; each value becomes a `name=value` pair for invitation-spec's parser. */
export interface NarrowArgRule {
  arg: string;
  oneOf?: readonly string[];
  suffix?: string;
}

export interface NarrowRequest {
  tools?: readonly string[];
  resourcePrefixes?: readonly string[];
  argConstraints?: readonly NarrowArgRule[];
  /** UTC time-of-day range, `HH:MM-HH:MM`. */
  window?: string;
  /** `30s`, `15m`, `1h`, `7d`. */
  expires?: string;
  maxCalls?: number;
  once?: boolean;
}

export interface NarrowDeps {
  authority: Authority;
  rootPublicKey: Parameters<Authority['parse']>[1];
  /** The invitation the caller uses for every other call on this connection. */
  getToken: () => string | undefined;
  session: string;
  now: () => Date;
  /** Without it, declared budgets are not enforced (same as ordinary calls). */
  usageStore?: UsageStore;
  /** Without it, nothing is revoked. */
  revocationStore?: RevocationStore;
}

export type NarrowResult =
  | { ok: true; invitation: string; blocks: number }
  | { ok: false; reason: ReasonCode; blocks?: number };

const KNOWN_KEYS = new Set(['tools', 'resourcePrefixes', 'argConstraints', 'window', 'expires', 'maxCalls', 'once']);

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

/** Builds a NarrowSpec from the request with the shared parsers. Throws on any bad field. */
function buildSpec(raw: unknown, now: Date): NarrowSpec {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SpecInputError('request must be an object');
  const req = raw as Record<string, unknown>;
  for (const key of Object.keys(req)) if (!KNOWN_KEYS.has(key)) throw new SpecInputError('unknown field');
  if (Object.keys(req).length === 0) throw new SpecInputError('empty request');
  const spec: NarrowSpec = {};
  if (req['tools'] !== undefined) {
    if (!isStringArray(req['tools'])) throw new SpecInputError('tools');
    spec.tools = req['tools'];
  }
  if (req['resourcePrefixes'] !== undefined) {
    if (!isStringArray(req['resourcePrefixes'])) throw new SpecInputError('resourcePrefixes');
    spec.resourcePrefixes = req['resourcePrefixes'];
  }
  if (req['argConstraints'] !== undefined) {
    const list = req['argConstraints'];
    if (!Array.isArray(list)) throw new SpecInputError('argConstraints');
    const exact: string[] = [];
    const suffixes: string[] = [];
    for (const rule of list as unknown[]) {
      if (typeof rule !== 'object' || rule === null || Array.isArray(rule)) throw new SpecInputError('argConstraints');
      const r = rule as Record<string, unknown>;
      if (typeof r['arg'] !== 'string' || (r['oneOf'] === undefined && r['suffix'] === undefined)) throw new SpecInputError('argConstraints');
      if (r['oneOf'] !== undefined) {
        if (!isStringArray(r['oneOf']) || r['oneOf'].length === 0) throw new SpecInputError('argConstraints');
        for (const v of r['oneOf']) exact.push(`${r['arg']}=${v}`);
      }
      if (r['suffix'] !== undefined) {
        if (typeof r['suffix'] !== 'string') throw new SpecInputError('argConstraints');
        suffixes.push(`${r['arg']}=${r['suffix']}`);
      }
    }
    const parsed = parseArgConstraints(exact, suffixes);
    if (parsed === undefined) throw new SpecInputError('argConstraints');
    spec.argConstraints = parsed;
  }
  if (req['window'] !== undefined) {
    if (typeof req['window'] !== 'string') throw new SpecInputError('window');
    spec.window = parseWindow(req['window']);
  }
  if (req['expires'] !== undefined) {
    if (typeof req['expires'] !== 'string') throw new SpecInputError('expires');
    spec.expiresAt = parseExpires(req['expires'], now);
  }
  if (req['maxCalls'] !== undefined) {
    if (typeof req['maxCalls'] !== 'number' || !Number.isSafeInteger(req['maxCalls'])) throw new SpecInputError('maxCalls');
    spec.maxCalls = parseMaxCalls(String(req['maxCalls']));
  }
  if (req['once'] !== undefined) {
    if (typeof req['once'] !== 'boolean') throw new SpecInputError('once');
    spec.once = req['once'];
  }
  return spec;
}

// Block source is the Datalog text the issuer wrote, so these two forms are exact for invitations
// this gateway's authority minted. A block that carries a session or expiry check the pattern does
// not read still gets enforced when the child is used; these reads only refuse earlier.
const SESSION_CHECK_RE = /check if session\("([^"]*)"\)/g;
const EXPIRY_CHECK_RE = /check if time\(\$t\), \$t < (\d+)/g;

function parentUsable(d: NarrowDeps, token: ReturnType<Authority['parse']>): boolean {
  const nowSec = Math.floor(d.now().getTime() / 1000);
  for (let i = 0; i < token.revocationIds.length; i++) {
    const source = token.raw.getBlockSource(i);
    for (const m of source.matchAll(SESSION_CHECK_RE)) if (m[1] !== d.session) return false;
    for (const m of source.matchAll(EXPIRY_CHECK_RE)) if (Number(m[1]) <= nowSec) return false;
  }
  return true;
}

/**
 * Narrows the caller's own invitation. Denies (nothing minted) on a missing, oversized, unparseable,
 * revoked, expired, or other-session invitation, on a request a parser rejects, on a request that
 * would widen (the authority refuses it, and Biscuit blocks can only add checks), and when a budget
 * is spent or a store errors. The token text never reaches an error or a reason.
 */
export async function handleNarrow(deps: NarrowDeps, ctx: CallContext): Promise<NarrowResult> {
  const text = deps.getToken();
  if (text === undefined || text === '') return { ok: false, reason: 'token_missing' };
  if (Buffer.byteLength(text, 'utf8') > MAX_TOKEN_BYTES) return { ok: false, reason: 'token_invalid' };
  let parent: ReturnType<Authority['parse']>;
  try {
    parent = deps.authority.parse(text, deps.rootPublicKey);
  } catch {
    return { ok: false, reason: 'token_invalid' };
  }
  const blocks = parent.blocks;
  try {
    if (deps.revocationStore !== undefined) {
      const answers = await Promise.all(parent.revocationIds.map((id) => deps.revocationStore!.isRevoked(id)));
      if (answers.some((revoked) => revoked)) return { ok: false, reason: 'token_invalid', blocks };
    }
    if (!parentUsable(deps, parent)) return { ok: false, reason: 'token_invalid', blocks };

    let budgets: Array<{ revocationId: string; maxCalls: number }> = [];
    if (deps.usageStore !== undefined) {
      budgets = deps.authority
        .blockBudgets(parent)
        .flatMap((b) => (b.maxCalls === undefined ? [] : [{ revocationId: b.revocationId, maxCalls: b.maxCalls }]));
    }

    let child: ReturnType<Authority['narrow']>;
    try {
      child = deps.authority.narrow(parent, buildSpec(ctx.args, deps.now()));
    } catch {
      return { ok: false, reason: 'authority_denied', blocks };
    }
    const invitation = deps.authority.serialize(child);
    if (deps.usageStore !== undefined && budgets.length > 0) {
      if ((await spendBudgets(deps.usageStore, budgets)) !== 'ok') return { ok: false, reason: 'authority_denied', blocks };
    }
    return { ok: true, invitation, blocks };
  } catch {
    return { ok: false, reason: 'authority_error', blocks };
  }
}

/** The synthetic `tools/list` entry. */
export const NARROW_TOOL_DEFINITION = {
  name: NARROW_TOOL,
  description:
    'Narrow your own invitation and get a new invitation that allows no more than yours. Give any of: tools, resourcePrefixes, argConstraints, window (HH:MM-HH:MM UTC), expires (30m, 1h, 7d), maxCalls, once. It can only narrow, never widen.',
  inputSchema: {
    type: 'object',
    properties: {
      tools: { type: 'array', items: { type: 'string' }, description: 'alias__tool names the new invitation allows' },
      resourcePrefixes: { type: 'array', items: { type: 'string' }, description: 'absolute path prefixes the new invitation allows' },
      argConstraints: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            arg: { type: 'string' },
            oneOf: { type: 'array', items: { type: 'string' } },
            suffix: { type: 'string' },
          },
          required: ['arg'],
        },
      },
      window: { type: 'string', description: 'UTC time-of-day range HH:MM-HH:MM' },
      expires: { type: 'string', description: 'for example 30m, 1h, 7d' },
      maxCalls: { type: 'integer', minimum: 1 },
      once: { type: 'boolean' },
    },
    additionalProperties: false,
  },
} as const;
