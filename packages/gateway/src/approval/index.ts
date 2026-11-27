export { APPROVAL_LIMITS, APPROVAL_REASONS } from './types.js';
export type {
  ApprovalDecision,
  ApprovalDecisionView,
  ApprovalGate,
  ApprovalListView,
  ApprovalReason,
  ApprovalRule,
  ApprovalSettings,
  ApprovalSettingsError,
  ApprovalState,
  ApprovalStore,
  ApprovalsPort,
  GateResult,
  PendingApprovalView,
  PendingRecord,
  RulesSource,
} from './types.js';
export { createApprovalGate } from './gate.js';
export type { ApprovalAuditState, ApprovalGateDeps } from './gate.js';
export { createEmptyApprovalsPort, defaultApprovalSettings } from './empty-port.js';
