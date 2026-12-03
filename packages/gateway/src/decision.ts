import { combineVerdicts } from '@uninvited/core';
import type { FieldChange, Verdict } from '@uninvited/core';
import type { ApprovalGate, GateResult } from './approval/types.js';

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
  | 'method_denied'
  | 'token_missing'
  | 'token_invalid'
  | 'tool_unmapped'
  | 'resource_missing'
  | 'resource_invalid'
  | 'authority_denied'
  | 'budget_exhausted'
  | 'authority_error'
  | 'authority_unavailable'
  | 'approval_denied'
  | 'approval_timeout'
  | 'approval_queue_full'
  | 'approval_unavailable'
  | 'approval_aborted'
  | 'approval_stale'
  | 'taint_hold'
  | 'taint_sink_denied'
  | 'secret_in_arguments';

/** `args` reach checks but are never logged. */
export interface CallContext {
  alias: string;
  tool: string;
  args: unknown;
  /** Current fingerprint of the tool, when known. */
  fingerprint?: string;
}

export interface CheckResult {
  verdict: Verdict;
  reasons: ReasonCode[];
  diff?: FieldChange[];
  /** Detail of the authority check; never holds token text. */
  authority?: { verdict: Verdict; reason: ReasonCode; blocks?: number };
  /**
   * Side effect an ALLOW needs (spending a call budget). decideCall runs it only when every check
   * allowed; it returns a reason to turn the call into a DENY, or undefined to keep the ALLOW.
   * A throw counts as uthority_error. Never present on a decideCall result.
   */
  commit?: () => Promise<ReasonCode | undefined>;
  /** Approval request id on a gate deny. */
  approvalId?: string;
  /** Set when the gate released the call: no budget was spent yet; check again without a gate. */
  approval?: { id: string; fingerprint: string };
}

export type Check = (ctx: CallContext) => CheckResult | Promise<CheckResult>;

/**
 * Optional response-guard steps for decideCall. `secret` returns findings for the call (rule and
 * argument name only, never values); any finding denies. `taint` is set for a sink call made while
 * tainted: `deny` denies, `hold` forces the approval gate to hold the call.
 */
export interface SecretGuardResult {
  findings: ReadonlyArray<unknown>;
  /** True when the scan hit a limit; the call is denied because it was not fully checked. */
  truncated: boolean;
}

export interface CallGuards {
  secret?: (ctx: CallContext) => ReadonlyArray<unknown> | SecretGuardResult;
  taint?: 'deny' | 'hold' | undefined;
}

/** The Biscuit authority check (check 2). Every check must ALLOW. */
export type AuthorityCheck = Check;

async function run(check: Check, ctx: CallContext, onThrow: ReasonCode): Promise<CheckResult> {
  try {
    return await check(ctx);
  } catch {
    return { verdict: 'DENY', reasons: [onThrow] };
  }
}

/**
 * Runs the identity check and the optional authority check; every check must ALLOW. The optional
 * approval gate runs only after every check allowed and before `commit`, so a held call spends no
 * budget. A `release` returns ALLOW with `approval` set and runs no commit: the caller must check
 * again without a gate (which commits) before forwarding.
 */
export async function decideCall(
  ctx: CallContext,
  identity: Check,
  authority?: AuthorityCheck,
  gate?: ApprovalGate,
  signal?: AbortSignal,
  guards?: CallGuards,
): Promise<CheckResult> {
  const results = [await run(identity, ctx, 'identity_error')];
  if (authority !== undefined) {
    const r = await run(authority, ctx, 'authority_error');
    if (r.authority === undefined && r.reasons[0] === 'authority_error' && r.verdict === 'DENY') {
      r.authority = { verdict: 'DENY', reason: 'authority_error' };
    }
    results.push(r);
  }
  const diff = results.find((r) => r.diff !== undefined)?.diff;
  const out: CheckResult = {
    verdict: combineVerdicts(results.map((r) => r.verdict)),
    reasons: results.flatMap((r) => r.reasons),
  };
  if (diff !== undefined) out.diff = diff;
  let detail = results.find((r) => r.authority !== undefined)?.authority;
  let released = false;
  if (out.verdict === 'ALLOW' && guards?.secret !== undefined) {
    let found: boolean;
    try {
      const r = guards.secret(ctx);
      found = Array.isArray(r) ? r.length > 0 : (r as SecretGuardResult).findings.length > 0 || (r as SecretGuardResult).truncated;
    } catch {
      found = true; // fail closed
    }
    if (found) {
      out.verdict = 'DENY';
      out.reasons = ['secret_in_arguments'];
    }
  }
  if (out.verdict === 'ALLOW' && guards?.taint === 'deny') {
    out.verdict = 'DENY';
    out.reasons = ['taint_sink_denied'];
  }
  if (out.verdict === 'ALLOW' && guards?.taint === 'hold' && gate === undefined) {
    out.verdict = 'DENY';
    out.reasons = ['approval_unavailable'];
  }
  if (out.verdict === 'ALLOW' && gate !== undefined) {
    let g: GateResult;
    try {
      g = await gate.check(ctx, signal, guards?.taint === 'hold' ? { forceHold: true } : undefined);
    } catch {
      g = { kind: 'deny', reason: 'approval_unavailable' };
    }
    if (g.kind === 'deny') {
      out.verdict = 'DENY';
      out.reasons = [g.reason];
      if (g.id !== undefined) out.approvalId = g.id;
    } else if (g.kind === 'release') {
      released = true;
      out.approval = { id: g.id, fingerprint: g.fingerprint };
    }
  }
  if (out.verdict === 'ALLOW' && !released) {
    const commit = results.find((r) => r.commit !== undefined)?.commit;
    if (commit !== undefined) {
      let denied: ReasonCode | undefined;
      try {
        denied = await commit();
      } catch {
        denied = 'authority_error';
      }
      if (denied !== undefined) {
        out.verdict = 'DENY';
        out.reasons = [denied];
        detail = { verdict: 'DENY', reason: denied, ...(detail?.blocks === undefined ? {} : { blocks: detail.blocks }) };
      }
    }
  }
  if (detail !== undefined) out.authority = detail;
  return out;
}
