import { ConsoleError } from '../console/types.js';
import type { ApprovalSettings, ApprovalsPort } from '../console/types.js';
import { APPROVAL_LIMITS } from './types.js';

export function defaultApprovalSettings(): ApprovalSettings {
  return {
    rules: [],
    holdMs: APPROVAL_LIMITS.holdMs.default,
    graceMs: APPROVAL_LIMITS.graceMs.default,
    maxPending: APPROVAL_LIMITS.maxPending.default,
  };
}

/** Stub used until a backend gets a real port: no requests, no rules, nothing stored. */
export function createEmptyApprovalsPort(): ApprovalsPort {
  return {
    list: async () => ({ pending: [] }),
    decide: () => Promise.reject(new ConsoleError('not_found', 404)),
    getSettings: async () => defaultApprovalSettings(),
    setSettings: async () => defaultApprovalSettings(),
  };
}
