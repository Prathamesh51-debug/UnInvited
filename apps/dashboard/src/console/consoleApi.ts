import type {
  AddHttpServer,
  ConnectEntries,
  CreateInvitation,
  CreatedInvitation,
  CreatedWebhook,
  CreateWebhook,
  InvitationView,
  NarrowInvitation,
  ResourceMapping,
  ServerView,
  StdioInput,
  StdioProposal,
  ToolView,
  UsageRow,
  WebhookView,
  WorkspaceInfo,
} from '@uninvited/gateway/console-types';

/** Where the console keeps its session. sessionStorage is tab-scoped and never sent by itself. */
export const SESSION_KEY = 'uninvited.console.session';

/** Failure from the console API. `code` is a closed server code, `error` when the body had none. */
export class ConsoleApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(`HTTP ${status} ${code}`);
    this.name = 'ConsoleApiError';
    this.status = status;
    this.code = code;
  }
}

/** Everything the console views call. The HTTP version below and the test fake implement it. */
export interface ConsoleApi {
  info(): Promise<WorkspaceInfo>;
  listServers(): Promise<ServerView[]>;
  refreshServer(alias: string): Promise<ServerView>;
  addHttpServer(input: AddHttpServer): Promise<ServerView>;
  removeServer(alias: string): Promise<void>;
  proposeStdioServer(input: StdioInput): Promise<StdioProposal>;
  confirmStdioServer(proposalId: string, commandLine: string): Promise<ServerView>;
  listTools(alias: string): Promise<ToolView[]>;
  listResourceMappings(alias: string): Promise<ResourceMapping[]>;
  setResourceMapping(alias: string, tool: string, arg: string): Promise<ResourceMapping>;
  removeResourceMapping(alias: string, tool: string): Promise<void>;
  approveIdentity(alias: string, expectedId: string): Promise<void>;
  /** `acceptRisk` is sent as `acceptRisk: true` only after the operator confirms a high-severity finding. */
  approveTool(alias: string, tool: string, expectedFingerprint: string, acceptRisk?: boolean): Promise<ToolView>;
  listInvitations(): Promise<InvitationView[]>;
  /** The only calls whose result carries token text. The caller must not store it. */
  createInvitation(input: CreateInvitation): Promise<CreatedInvitation>;
  narrowInvitation(input: NarrowInvitation): Promise<CreatedInvitation>;
  revokeInvitation(id: string): Promise<InvitationView>;
  connectEntries(): Promise<ConnectEntries>;
  usage(): Promise<UsageRow[]>;
  listWebhooks(): Promise<WebhookView[]>;
  /** The only call whose result carries a webhook secret. The caller must not store it. */
  createWebhook(input: CreateWebhook): Promise<CreatedWebhook>;
  removeWebhook(id: string): Promise<void>;
}

const MESSAGES: Record<string, string> = {
  header_not_env: 'A header value must be env:NAME, the name of an environment variable.',
  policy_denied: 'The upstream policy refused this URL.',
  not_found: 'That item no longer exists. Reload the page.',
  conflict: 'An item with that name already exists.',
  invalid_input: 'Check the values you entered.',
  config_invalid: 'The gateway config file cannot be read or is not valid.',
  upstream_unreachable: 'The upstream server could not be reached.',
  changed_since_viewed: 'The tool changed after you looked at it. Review the new version and approve again.',
  identity_not_approved: "This server's identity is not approved yet. Approve it with the CLI first.",
  risk_not_accepted: 'This tool has a high-severity risk finding. Confirm the risk to approve it.',
  key_unavailable: 'The authority key could not be loaded.',
  registry_unreadable: 'The invitation registry could not be read.',
  usage_unreadable: 'The usage store could not be read.',
  tools_invalid: 'Check the tool names. Use alias/tool or alias__tool, one per line.',
  prefix_invalid: 'Check the path prefixes. Each must be an absolute path.',
  expiry_invalid: 'Check the expiry. Use a duration such as 1h or 30m.',
  window_invalid: 'Check the time window. Use HH:MM-HH:MM in UTC.',
  budget_invalid: 'Check the call limit. It must be a positive whole number.',
  token_invalid: 'The parent invitation text is missing or not valid.',
  too_many: 'This workspace reached a limit. Remove an item and try again.',
  spec_empty: 'Choose at least one tool or path prefix.',
};

/** Fixed, human text for a failed call. Never echoes server or user text. */
export function describeError(err: unknown): string {
  if (err instanceof ConsoleApiError) {
    const known = MESSAGES[err.code];
    if (known !== undefined) return known;
    if (err.status === 401) return 'The session ended. Restart `uninvited ui` and open the new URL.';
    if (err.status === 429) return 'Too many attempts. Restart `uninvited ui`.';
    return `Request failed (${err.code}).`;
  }
  return 'Something went wrong.';
}

export interface SessionEnv {
  fetch: typeof fetch;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  location: { hash: string; pathname: string; search: string };
  history: { replaceState(data: unknown, unused: string, url?: string | URL | null): void };
}

export type SessionResult = { session: string } | { session: null; reason: 'none' | 'rejected' };

/**
 * Turns the one-time `#secret=...` fragment into a session. The fragment is removed from the
 * address bar before the exchange, so the secret never stays in the URL, history entry, or a
 * later request. The session goes to sessionStorage; it is never put in a URL or a cookie.
 */
export async function bootstrapSession(env: SessionEnv): Promise<SessionResult> {
  const params = new URLSearchParams(env.location.hash.replace(/^#/, ''));
  const secret = params.get('secret');
  if (secret !== null) {
    env.history.replaceState(null, '', env.location.pathname + env.location.search);
    try {
      const res = await env.fetch('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret }),
        credentials: 'omit',
      });
      if (res.ok) {
        const body = (await res.json()) as { session?: unknown };
        if (typeof body.session === 'string' && body.session !== '') {
          env.storage.setItem(SESSION_KEY, body.session);
          return { session: body.session };
        }
      }
    } catch {
      // fall through: treated as rejected
    }
    env.storage.removeItem(SESSION_KEY);
    return { session: null, reason: 'rejected' };
  }
  const kept = env.storage.getItem(SESSION_KEY);
  return kept ? { session: kept } : { session: null, reason: 'none' };
}

export interface HttpApiOptions {
  session: string;
  fetch?: typeof fetch;
  /** Route prefix replacing `/api`. The hosted app passes `/api/ws`. */
  base?: string;
  /** Called when the server answers 401, so the shell can drop the dead session. */
  onUnauthorized?: () => void;
}

export function createConsoleApi(options: HttpApiOptions): ConsoleApi {
  const doFetch = options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const enc = encodeURIComponent;

  const base = options.base ?? '/api';
  async function call<T>(method: string, apiPath: string, body?: unknown): Promise<T> {
    const path = base + apiPath.slice('/api'.length);
    const headers: Record<string, string> = { Authorization: `Bearer ${options.session}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const init: RequestInit = { method, headers, credentials: 'omit' };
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
      const missingWorkspace = base === '/api/ws' && apiPath === '/api/info' && res.status === 404 && code === 'not_found';
      if (res.status === 401 || missingWorkspace) options.onUnauthorized?.();
      throw new ConsoleApiError(res.status, code);
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    return (text === '' ? undefined : JSON.parse(text)) as T;
  }

  return {
    info: () => call('GET', '/api/info'),
    listServers: () => call('GET', '/api/servers'),
    refreshServer: (alias) => call('POST', `/api/servers/${enc(alias)}/refresh`, {}),
    addHttpServer: (input) => call('POST', '/api/servers', input),
    removeServer: (alias) => call('DELETE', `/api/servers/${enc(alias)}`),
    proposeStdioServer: (input) => call('POST', '/api/servers/stdio/propose', input),
    confirmStdioServer: (proposalId, commandLine) =>
      call('POST', '/api/servers/stdio/confirm', { proposalId, commandLine }),
    listTools: (alias) => call('GET', `/api/servers/${enc(alias)}/tools`),
    listResourceMappings: (alias) => call('GET', `/api/servers/${enc(alias)}/resources`),
    setResourceMapping: (alias, tool, arg) =>
      call('PUT', `/api/servers/${enc(alias)}/resources/${enc(tool)}`, { arg }),
    removeResourceMapping: (alias, tool) => call('DELETE', `/api/servers/${enc(alias)}/resources/${enc(tool)}`),
    approveIdentity: (alias, expectedId) =>
      call('POST', `/api/servers/${enc(alias)}/identity/approve`, { expectedId }),
    approveTool: (alias, tool, expectedFingerprint, acceptRisk) =>
      call('POST', `/api/servers/${enc(alias)}/tools/${enc(tool)}/approve`, {
        expectedFingerprint,
        ...(acceptRisk === true ? { acceptRisk: true } : {}),
      }),
    listInvitations: () => call('GET', '/api/invitations'),
    createInvitation: (input) => call('POST', '/api/invitations', input),
    narrowInvitation: (input) => call('POST', `/api/invitations/${enc(input.parentId)}/narrow`, input),
    revokeInvitation: (id) => call('POST', `/api/invitations/${enc(id)}/revoke`, {}),
    connectEntries: () => call('GET', '/api/connect'),
    usage: () => call('GET', '/api/usage'),
    listWebhooks: () => call('GET', '/api/webhooks'),
    createWebhook: (input) => call('POST', '/api/webhooks', input),
    removeWebhook: (id) => call('DELETE', `/api/webhooks/${enc(id)}`),
  };
}
