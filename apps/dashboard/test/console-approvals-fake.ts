import type { ApprovalSettings, PendingApprovalView } from '@uninvited/gateway/console-types';
import type { ApprovalsApi } from '../src/console/approvalsApi';
import { ConsoleApiError } from '../src/console/consoleApi';

export interface FakeApprovalsApi extends ApprovalsApi {
  pending: PendingApprovalView[];
  settings: ApprovalSettings;
  /** `id decision` strings, in order. */
  calls: string[];
  /** Rejects the next call once. */
  failNext: ConsoleApiError | null;
  /** Ids that already hold a decision; deciding them answers `conflict`. */
  decided: Set<string>;
}

export function makeFakeApprovalsApi(pending: PendingApprovalView[] = []): FakeApprovalsApi {
  const api: FakeApprovalsApi = {
    pending,
    settings: { rules: [], holdMs: 15000, graceMs: 60000, maxPending: 20 },
    calls: [],
    failNext: null,
    decided: new Set(),
    async list() {
      if (api.failNext !== null) {
        const e = api.failNext;
        api.failNext = null;
        throw e;
      }
      return { pending: api.pending.map((p) => ({ ...p })) };
    },
    async decide(id, decision) {
      api.calls.push(`${id} ${decision}`);
      if (api.failNext !== null) {
        const e = api.failNext;
        api.failNext = null;
        throw e;
      }
      if (api.decided.has(id)) throw new ConsoleApiError(409, 'conflict');
      if (!api.pending.some((p) => p.id === id)) throw new ConsoleApiError(404, 'not_found');
      api.decided.add(id);
      api.pending = api.pending.filter((p) => p.id !== id);
      return { id, decision };
    },
    async getSettings() {
      return { ...api.settings, rules: api.settings.rules.map((r) => ({ ...r })) };
    },
    async setSettings(settings) {
      api.calls.push('setSettings');
      if (api.failNext !== null) {
        const e = api.failNext;
        api.failNext = null;
        throw e;
      }
      api.settings = { ...settings, rules: settings.rules.map((r) => ({ ...r })) };
      return api.settings;
    },
  };
  return api;
}
