// Contracts for human approval (spec human-approval). Types and limits only; no behavior.
import type { CallContext } from '../decision.js';
import type { ApprovalDecision, ApprovalRule, ApprovalSettings, ApprovalState } from '../console/types.js';

export type { ApprovalDecision, ApprovalRule, ApprovalSettings, ApprovalState };
export type {
  ApprovalDecisionView,
  ApprovalListView,
  ApprovalsPort,
  PendingApprovalView,
} from '../console/types.js';

export type ApprovalReason =
  | 'approval_denied'
  | 'approval_timeout'
  | 'approval_queue_full'
  | 'approval_unavailable'
  | 'approval_aborted'
  | 'approval_stale';

export const APPROVAL_REASONS: readonly ApprovalReason[] = [
  'approval_denied',
  'approval_timeout',
  'approval_queue_full',
  'approval_unavailable',
  'approval_aborted',
  'approval_stale',
];

/** Limits and defaults from the design. Bounds are inclusive. */
export const APPROVAL_LIMITS = {
  holdMs: { min: 1000, max: 120_000, default: 15_000 },
  graceMs: { min: 5000, max: 300_000, default: 60_000 },
  maxPending: { min: 1, max: 100, default: 20 },
  maxRules: 50,
  resourceChars: 256,
  previewArgs: 16,
  previewPrefixChars: 4,
  argNames: 32,
  idBits: 128,
} as const;

/** Closed error codes of the settings parser. */
export type ApprovalSettingsError =
  | 'settings_invalid'
  | 'unknown_key'
  | 'nul_character'
  | 'tool_pattern_invalid'
  | 'resource_prefix_invalid'
  | 'too_many_rules'
  | 'number_out_of_bounds';

export interface PendingRecord {
  /** 128-bit random hex. */
  id: string;
  scope: string;
  ownerPid?: number;
  alias: string;
  tool: string;
  /** Normalized, cut to 256 characters. */
  resource?: string;
  /** Names only; no argument values. */
  argNames: string[];
  /** Only when the matching rule opts in. */
  preview?: Record<string, string>;
  fingerprint: string;
  /** Keyed digest of the canonical arguments. The key is random per gate and never stored. */
  argsDigest: string;
  state: ApprovalState;
  holdUntilMs: number;
  graceUntilMs: number;
}

export interface ApprovalStore {
  readonly scope: string;
  create(r: PendingRecord, max: number): Promise<'ok' | 'full'>;
  list(nowMs: number): Promise<PendingRecord[]>;
  update(r: PendingRecord): Promise<void>;
  /** Write-once. `not_found` for an unknown id, an expired record, or a different scope. */
  decide(scope: string, id: string, d: ApprovalDecision, nowMs: number): Promise<'ok' | 'not_found' | 'already_decided'>;
  decision(id: string): Promise<ApprovalDecision | undefined>;
  remove(id: string): Promise<void>;
  clear(): Promise<void>;
}

export type GateResult =
  | { kind: 'none' }
  | { kind: 'deny'; reason: ApprovalReason; id?: string }
  | { kind: 'release'; id: string; fingerprint: string };

export interface GateCheckOptions {
  forceHold?: boolean;
}

export interface ApprovalGate {
  /**
   * `forceHold` holds the call even when no rule matches (taint guard): a synthetic rule for the
   * call's `alias/tool` with default hold and grace times and no preview. Without it, behavior is
   * unchanged.
   */
  check(ctx: CallContext, signal?: AbortSignal, opts?: GateCheckOptions): Promise<GateResult>;
  close(): Promise<void>;
}

export interface RulesSource {
  /** Rejects when the rules cannot be read; the gate then denies. */
  load(): Promise<ApprovalSettings>;
}
