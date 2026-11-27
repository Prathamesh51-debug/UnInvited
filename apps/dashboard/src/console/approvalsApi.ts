import { APPROVAL_ROUTES } from '@uninvited/gateway/console-types';
import type {
  ApprovalDecision,
  ApprovalDecisionView,
  ApprovalListView,
  ApprovalSettings,
} from '@uninvited/gateway/console-types';
import { ConsoleApiError, type HttpApiOptions } from './consoleApi.js';

/**
 * What the Approvals views call. Routes are `APPROVAL_ROUTES` in `console/types.ts`. Failures reject
 * with `ConsoleApiError` carrying a closed code (`not_found`, `conflict`, `invalid_input`).
 * `createApprovalsApi` is the HTTP client; tests of the views use `console-approvals-fake.ts`.
 */
export interface ApprovalsApi {
  list(): Promise<ApprovalListView>;
  decide(id: string, decision: ApprovalDecision): Promise<ApprovalDecisionView>;
  getSettings(): Promise<ApprovalSettings>;
  setSettings(settings: ApprovalSettings): Promise<ApprovalSettings>;
}

/** HTTP client for the four approval routes. `base` replaces `/api` (hosted passes `/api/ws`). */
export function createApprovalsApi(options: HttpApiOptions): ApprovalsApi {
  const doFetch = options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const base = options.base ?? '/api';

  async function call<T>(route: { method: string; path: string }, params: Record<string, string>, body?: unknown): Promise<T> {
    let apiPath: string = route.path;
    for (const [name, value] of Object.entries(params)) {
      apiPath = apiPath.replace(`:${name}`, encodeURIComponent(value));
    }
    const path = base + apiPath.slice('/api'.length);
    const headers: Record<string, string> = { Authorization: `Bearer ${options.session}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const init: RequestInit = { method: route.method, headers, credentials: 'omit' };
    if (body !== undefined) init.body = JSON.stringify(body);
    const res = await doFetch(path, init);
    if (!res.ok) {
      let code = 'error';
      try {
        const parsed = (await res.json()) as { error?: unknown };
        if (typeof parsed.error === 'string') code = parsed.error;
      } catch {
        // not JSON
      }
      if (res.status === 401) options.onUnauthorized?.();
      throw new ConsoleApiError(res.status, code);
    }
    const text = await res.text();
    return (text === '' ? undefined : JSON.parse(text)) as T;
  }

  return {
    list: () => call(APPROVAL_ROUTES.list, {}),
    decide: (id, decision) => call(APPROVAL_ROUTES.decide, { id }, { decision }),
    getSettings: () => call(APPROVAL_ROUTES.getRules, {}),
    setSettings: (settings) => call(APPROVAL_ROUTES.setRules, {}, settings),
  };
}
