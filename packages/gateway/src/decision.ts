import { combineVerdicts } from '@uninvited/core';
import type { FieldChange, Verdict } from '@uninvited/core';

export type ReasonCode =
  | 'ok'
  | 'identity_mismatch'
  | 'identity_unpinned'
  | 'identity_error'
  | 'tool_unknown'
  | 'tool_pending'
  | 'tool_quarantined'
  | 'tool_changed'
  | 'relist_required'
  | 'upstream_unavailable'
  | 'transport_unsupported'
  | 'lock_invalid'
  | 'method_denied';

/** `args` reach checks but are never logged. */
export interface CallContext {
  alias: string;
  tool: string;
  args: unknown;
}

export interface CheckResult {
  verdict: Verdict;
  reasons: ReasonCode[];
  diff?: FieldChange[];
}

export type Check = (ctx: CallContext) => CheckResult | Promise<CheckResult>;

/** Seam for the Biscuit authority check, added by a later spec. Not wired in this spec. */
export type AuthorityCheck = Check;

async function run(check: Check, ctx: CallContext): Promise<CheckResult> {
  try {
    return await check(ctx);
  } catch {
    return { verdict: 'DENY', reasons: ['identity_error'] };
  }
}

/** Runs the identity check and the optional authority check; every check must ALLOW. */
export async function decideCall(ctx: CallContext, identity: Check, authority?: AuthorityCheck): Promise<CheckResult> {
  const results = [await run(identity, ctx)];
  if (authority !== undefined) results.push(await run(authority, ctx));
  const diff = results.find((r) => r.diff !== undefined)?.diff;
  const out: CheckResult = {
    verdict: combineVerdicts(results.map((r) => r.verdict)),
    reasons: results.flatMap((r) => r.reasons),
  };
  if (diff !== undefined) out.diff = diff;
  return out;
}
