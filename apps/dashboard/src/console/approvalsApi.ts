import type {
  ApprovalDecision,
  ApprovalDecisionView,
  ApprovalListView,
  ApprovalSettings,
} from '@uninvited/gateway/console-types';

/**
 * What the Approvals views call. Routes are `APPROVAL_ROUTES` in `console/types.ts`. Failures reject
 * with `ConsoleApiError` carrying a closed code (`not_found`, `conflict`, `invalid_input`).
 * The HTTP client (`createApprovalsApi`) is added by task 3.3; tests use `console-approvals-fake.ts`.
 */
export interface ApprovalsApi {
  list(): Promise<ApprovalListView>;
  decide(id: string, decision: ApprovalDecision): Promise<ApprovalDecisionView>;
  getSettings(): Promise<ApprovalSettings>;
  setSettings(settings: ApprovalSettings): Promise<ApprovalSettings>;
}
