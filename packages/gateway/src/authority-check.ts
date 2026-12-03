// Check 2 (authority): maps a tool call to a resource path and asks the authority whether the
// current invitation covers it. Fails closed. The token, session, and resource never reach
// results, logs, or errors.
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { createAuthority, loadRootPublicKey } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import type { GatewayConfig } from './config.js';
import { createEventsAuthorizer } from './events-auth.js';
import { createFileRevocationStore } from './revocation-store.js';
import type { RevocationStore } from './revocation-store.js';
import { createFileUsageStore } from './usage-store.js';
import type { UsageStore } from './usage-store.js';
import type { AuthorityCheck, CallContext, CheckResult, ReasonCode } from './decision.js';
import type { NarrowDeps } from './reserved-narrow.js';

export const MAX_TOKEN_BYTES = 16 * 1024;
const SESSION_RE = /^[A-Za-z0-9_-]{8,64}$/;

type RootPublicKey = Parameters<Authority['parse']>[1];
type ParsedToken = ReturnType<Authority['parse']>;

export interface AuthorityDeps {
  authority: Authority;
  rootPublicKey: RootPublicKey;
  resources: GatewayConfig['resources'];
  getToken: () => string | undefined;
  session: string;
  now: () => Date;
  /** Spends declared max_calls budgets. Without it, declared budgets are not enforced. */
  usageStore?: UsageStore;
  /** Denies tokens with any revoked block. Without it, nothing is revoked. */
  revocationStore?: RevocationStore;
}

// Mirrors the authority's own argValues limits. A value that would make the authority reject the
// whole request is left out instead, so a constrained argument that is unusable reads as missing
// (the constraint then denies) while unrelated arguments cannot deny a call by themselves.
const ARG_NAME_OK = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const ARG_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const ARG_MAX_LENGTH = 1024;
const ARG_MAX_ENTRIES = 32;

/** Top-level string arguments only; never stringifies other types. Values are not logged or returned in errors. */
export function collectArgValues(args: unknown): Record<string, string> | undefined {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return undefined;
  const entries: Array<[string, string]> = [];
  for (const [name, value] of Object.entries(args as Record<string, unknown>)) {
    if (entries.length >= ARG_MAX_ENTRIES) break;
    if (!ARG_NAME_OK.test(name) || typeof value !== 'string') continue;
    if (value.length > ARG_MAX_LENGTH || ARG_CONTROL.test(value) || value.toLowerCase().startsWith('ed25519/')) continue;
    entries.push([name, value]);
  }
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

function deny(reason: ReasonCode, blocks?: number): CheckResult {
  const authority: NonNullable<CheckResult['authority']> = { verdict: 'DENY', reason };
  if (blocks !== undefined) authority.blocks = blocks;
  return { verdict: 'DENY', reasons: [reason], authority };
}

/**
 * Spends one call from the counter of every block that declares a budget (each block counts against
 * its own revocation id, so minting child tokens cannot reset a parent's budget). Counters are
 * incremented in order; if any is exhausted or a store call fails, every confirmed increment taken
 * by this call is given back. An uncertain write is left charged to preserve the budget. A counter may briefly read high
 * while another call holds an increment it will give back, which can only deny extra calls, never
 * admit more than a declared budget. A crash between increments can leave a count spent.
 */
export async function spendBudgets(
  store: UsageStore,
  budgets: ReadonlyArray<{ revocationId: string; maxCalls: number }>,
): Promise<'ok' | 'exhausted' | 'error'> {
  const taken: string[] = [];
  let outcome: 'exhausted' | 'error' | undefined;
  for (const b of budgets) {
    try {
      const n = await store.increment(b.revocationId);
      taken.push(b.revocationId);
      if (n > b.maxCalls) {
        outcome = 'exhausted';
        break;
      }
    } catch {
      // Refunding an unconfirmed write could undo an unrelated, already committed reservation.
      outcome = 'error';
      break;
    }
  }
  if (outcome === undefined) return 'ok';
  for (const id of taken) await store.release(id).catch(() => {});
  return outcome;
}

/** Gateway form of `spendBudgets`: a spent budget is `budget_exhausted`, a store error is `authority_denied`. */
export async function spend(
  store: UsageStore,
  budgets: ReadonlyArray<{ revocationId: string; maxCalls: number }>,
): Promise<ReasonCode | undefined> {
  const outcome = await spendBudgets(store, budgets);
  if (outcome === 'ok') return undefined;
  return outcome === 'exhausted' ? 'budget_exhausted' : 'authority_denied';
}

export function createAuthorityCheck(d: AuthorityDeps): AuthorityCheck {
  let cached: { text: string; token: ParsedToken | undefined } | undefined;

  function parseToken(text: string): ParsedToken | undefined {
    if (cached !== undefined && cached.text === text) return cached.token;
    let token: ParsedToken | undefined;
    try {
      token = d.authority.parse(text, d.rootPublicKey);
    } catch {
      token = undefined;
    }
    cached = { text, token };
    return token;
  }

  return async (ctx: CallContext): Promise<CheckResult> => {
    const mapping = Object.hasOwn(d.resources, ctx.alias) ? d.resources[ctx.alias]?.[ctx.tool] : undefined;
    if (mapping === undefined || !Object.hasOwn(d.resources[ctx.alias] ?? {}, ctx.tool)) return deny('tool_unmapped');

    const args = ctx.args;
    const resource =
      typeof args === 'object' && args !== null && Object.hasOwn(args, mapping.arg)
        ? (args as Record<string, unknown>)[mapping.arg]
        : undefined;
    if (typeof resource !== 'string') return deny('resource_missing');

    const text = d.getToken();
    if (text === undefined || text === '') return deny('token_missing');
    if (Buffer.byteLength(text, 'utf8') > MAX_TOKEN_BYTES) return deny('token_invalid');
    const token = parseToken(text);
    if (token === undefined) return deny('token_invalid');

    // Revocation: any block of the chain being revoked revokes the whole token. Fail closed on error.
    if (d.revocationStore !== undefined) {
      try {
        const answers = await Promise.all(token.revocationIds.map((id) => d.revocationStore!.isRevoked(id)));
        if (answers.some((revoked) => revoked)) return deny('token_invalid', token.blocks);
      } catch {
        return deny('authority_error', token.blocks);
      }
    }

    // Budgets declared in any block of the chain. Unreadable budget declarations deny.
    let budgets: Array<{ revocationId: string; maxCalls: number }> = [];
    if (d.usageStore !== undefined) {
      try {
        budgets = d.authority
          .blockBudgets(token)
          .flatMap((b) => (b.maxCalls === undefined ? [] : [{ revocationId: b.revocationId, maxCalls: b.maxCalls }]));
      } catch {
        return deny('authority_error', token.blocks);
      }
    }

    const request: Parameters<Authority['authorize']>[1] = {
      server: ctx.alias,
      tool: ctx.tool,
      resource,
      session: d.session,
      now: d.now(),
    };
    if (ctx.fingerprint !== undefined) request.fingerprint = ctx.fingerprint;
    const argValues = collectArgValues(args);
    if (argValues !== undefined) request.argValues = argValues;
    const r = d.authority.authorize(token, request);
    if (r.verdict === 'ALLOW') {
      const allow: CheckResult = {
        verdict: 'ALLOW',
        reasons: [],
        authority: { verdict: 'ALLOW', reason: 'ok', blocks: r.blocks },
      };
      if (budgets.length > 0 && d.usageStore !== undefined) allow.commit = () => spend(d.usageStore!, budgets);
      return allow;
    }
    const reason: ReasonCode =
      r.reason === 'resource_invalid' ? 'resource_invalid' : r.reason === 'logic' ? 'authority_denied' : 'authority_error';
    return deny(reason, r.blocks);
  };
}

/** Denies every call. Used when authority is required but cannot run. */
export function denyAllAuthority(reason: 'authority_unavailable'): AuthorityCheck {
  return () => deny(reason);
}

export async function setupAuthority(
  config: GatewayConfig,
  o: { env: NodeJS.ProcessEnv; keyDir: string; now?: () => Date; getToken?: () => string | undefined },
): Promise<
  { check: AuthorityCheck; session: string; authorizeEvents: (token: string) => Promise<boolean>; narrow?: NarrowDeps } | undefined
> {
  if (config.authority === 'off') return undefined;

  const fromEnv = o.env['UNINVITED_SESSION'];
  const session = fromEnv !== undefined && SESSION_RE.test(fromEnv) ? fromEnv : randomBytes(16).toString('hex');
  const now = o.now ?? (() => new Date());

  try {
    const authority = await createAuthority({ now });
    const rootPublicKey = await loadRootPublicKey(authority.biscuit, o.keyDir);
    const token = o.env['UNINVITED_TOKEN'];
    const usageStore = createFileUsageStore(config.usageDir ?? resolve('.uninvited/usage'));
    const revocationStore = createFileRevocationStore(config.revocationDir ?? resolve('.uninvited'));
    const check = createAuthorityCheck({
      usageStore,
      revocationStore,
      authority,
      rootPublicKey,
      resources: config.resources,
      getToken: o.getToken ?? (() => token),
      session,
      now,
    });
    const authorizeEvents = createEventsAuthorizer({ authority, rootPublicKey, session, now, revocationStore });
    const narrow: NarrowDeps = {
      authority,
      rootPublicKey,
      getToken: o.getToken ?? (() => token),
      session,
      now,
      usageStore,
      revocationStore,
    };
    return { check, session, authorizeEvents, narrow };
  } catch {
    process.stderr.write('uninvited: authority unavailable (cannot load Biscuit or the root public key); denying all calls\n');
    return { check: denyAllAuthority('authority_unavailable'), session, authorizeEvents: async () => false };
  }
}
