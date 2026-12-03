// Data types shared by the console server, every ConsoleBackend, and the console UI.
// This file imports nothing: the UI imports it as types only, and a hosted backend must be
// able to implement it without file-system types. Paths appear only as display labels.

export type ErrorCode =
  | 'header_not_env'
  /** Only a real UpstreamPolicy refusal (scheme, userinfo, host rules). */
  | 'policy_denied'
  | 'not_found'
  /** For example a duplicate alias. */
  | 'conflict'
  /** Malformed input, such as an unparsable URL or a config the parser rejects. */
  | 'invalid_input'
  /** The gateway's own config file cannot be read or parsed. */
  | 'config_invalid'
  | 'upstream_unreachable'
  | 'changed_since_viewed'
  | 'identity_not_approved'
  /** The tool has a high-severity risk finding and the approval did not set `acceptRisk: true`. */
  | 'risk_not_accepted'
  | 'key_unavailable'
  | 'registry_unreadable'
  | 'usage_unreadable'
  // Mirrors the authority package's InvitationErrorCode.
  | 'tools_invalid'
  | 'prefix_invalid'
  | 'expiry_invalid'
  | 'fingerprint_invalid'
  | 'session_invalid'
  | 'spec_empty'
  | 'token_invalid'
  | 'arg_invalid'
  | 'window_invalid'
  | 'budget_invalid'
  | 'too_many';

/** Error with a closed code and a fixed message. The message never carries input or secret text. */
export class ConsoleError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  constructor(code: ErrorCode, status: number = 400) {
    super(code);
    this.name = 'ConsoleError';
    this.code = code;
    this.status = status;
  }
}

/** Present on a hosted workspace only. No secret: the gateway URL contains the public workspace id. */
export interface HostedWorkspaceInfo {
  gatewayUrl: string;
  /** True unless the operator declared persistent storage. Data is then lost on restart or redeploy. */
  ephemeral: boolean;
  session: string;
  demo: { available: boolean; present: boolean; changed: boolean };
  quotas: { servers: number; tools: number; invitations: number };
}

export interface WorkspaceInfo {
  id: string;
  kind: 'local' | 'hosted';
  hosted?: HostedWorkspaceInfo;
  /** Display label only (for example the config file name). Not a path to open. */
  label: string;
  /** Authority public key in `ed25519/<hex>` form. Never the private key. */
  authority: string;
}

// ---- Change-watch webhooks. Types are defined in webhooks/types.ts and re-declared here so this
// file stays import-free. They must stay structurally identical. ----

export type WebhookEventType = 'tool_changed' | 'tool_quarantined' | 'call_denied' | 'identity_changed';
export type WebhookFormat = 'generic' | 'slack' | 'discord';

/** A webhook without its secret. */
export interface WebhookView {
  id: string;
  url: string;
  format: WebhookFormat;
  subscribedTypes: WebhookEventType[];
  createdAtMs: number;
  disabledAtMs?: number;
}

export interface CreateWebhook {
  url: string;
  format: WebhookFormat;
  subscribedTypes: WebhookEventType[];
}

/** The only result that carries the signing secret, shown once. */
export interface CreatedWebhook {
  webhook: WebhookView;
  secret: string;
}

export type ServerTransport = 'http' | 'stdio';
export type ServerStatus = 'connected' | 'unreachable' | 'policy_denied' | 'identity_changed';

export interface ServerView {
  alias: string;
  transport: ServerTransport;
  /** URL for http, command line for stdio. Display only. */
  target: string;
  /** Header names only, never values. */
  headerNames: string[];
  status: ServerStatus;
  /** Current identity id the console resolved. Absent when it could not be resolved. Send it back to approve. */
  identityId?: string;
  /** The approved or quarantined identity id in the lockfile, only when it differs from identityId. */
  pinnedIdentityId?: string;
}

export interface AddHttpServer {
  alias: string;
  url: string;
  /** Header name to `env:NAME`. Any other value is rejected with `header_not_env`. */
  headers?: Record<string, string>;
}

export interface StdioInput {
  alias: string;
  command: string;
  args?: string[];
  cwd?: string;
}

export interface StdioProposal {
  proposalId: string;
  commandLine: string;
  cwd: string;
}

export type ToolState = 'approved' | 'new' | 'changed' | 'quarantined';

export interface ToolDiffEntry {
  field: string;
  /** Canonical JSON, cut to 200 characters. */
  before: string;
  after: string;
}

/** Structurally identical to `RiskFinding` in `@uninvited/core`; re-declared so this file stays import-free. */
export interface RiskFindingView {
  rule: 'invisible_char' | 'instruction_phrase' | 'tool_or_secret_reference' | 'excessive_length' | 'encoded_blob';
  severity: 'low' | 'medium' | 'high';
  /** Dot/bracket path starting at `name`, `description`, or `inputSchema`. */
  field: string;
  /** Escaped, at most 80 characters, never a raw control or invisible character. */
  excerpt: string;
}

export interface ToolRiskView {
  findings: RiskFindingView[];
  highestSeverity: 'low' | 'medium' | 'high';
}

/** Body of the tool approval request. `acceptRisk` must be exactly `true` to approve a high-severity tool. */
export interface ApproveToolRequest {
  expectedFingerprint: string;
  acceptRisk?: boolean;
}

export interface ToolView {
  alias: string;
  name: string;
  fingerprint: string;
  pinned?: string;
  state: ToolState;
  diff?: ToolDiffEntry[];
  /** Names of the top-level string properties of the tool's input schema, for choosing a resource argument. Absent when the schema was not read. */
  stringArgs?: string[];
  /** Scanner findings for the tool's current definition. Absent when there are none or the definition was not read. */
  risk?: ToolRiskView;
}

/** Which argument of a tool holds the resource path the authority check matches. Without one the tool is denied (`tool_unmapped`). */
export interface ResourceMapping {
  alias: string;
  tool: string;
  arg: string;
}

export type InvitationStatus = 'active' | 'expired' | 'revoked';

export interface InvitationRuleSummary {
  /** Top-level string argument constraints. */
  args: Array<{ arg: string; oneOf?: string[]; suffix?: string }>;
  /** UTC time-of-day range as minutes since midnight. */
  window?: { startMinute: number; endMinute: number };
  maxCalls?: number;
  once?: boolean;
  session?: string;
  /** Tool key (`alias/tool`) to the approved fingerprint it is bound to. */
  fingerprints?: Record<string, string>;
}

export interface InvitationView {
  id: string;
  label: string;
  /** ISO 8601 UTC. */
  createdAt: string;
  expiresAt: string;
  tools: string[];
  prefixes: string[];
  rules: InvitationRuleSummary;
  parentId?: string;
  revocationIds: string[];
  status: InvitationStatus;
  /** True when the backend keeps the token text and can narrow it by id. */
  tokenKept: boolean;
}

export interface CreateInvitation {
  label: string;
  tools: string[];
  prefixes: string[];
  /** Duration text as the `invite` command accepts it, for example `1h`. */
  expires: string;
  args?: Array<{ arg: string; oneOf?: string[]; suffix?: string }>;
  /** UTC range as `HH:MM-HH:MM`. */
  window?: string;
  maxCalls?: number;
  once?: boolean;
  session?: string;
  fingerprints?: Record<string, string>;
  keepToken?: boolean;
}

export interface NarrowInvitation {
  /** Registered parent id. */
  parentId: string;
  /** Required when the parent token is not kept. */
  token?: string;
  label: string;
  tools?: string[];
  prefixes?: string[];
  expires?: string;
  args?: Array<{ arg: string; oneOf?: string[]; suffix?: string }>;
  window?: string;
  maxCalls?: number;
  once?: boolean;
  session?: string;
  keepToken?: boolean;
}

/** The only result that carries token text. */
export interface CreatedInvitation {
  view: InvitationView;
  token: string;
}

export interface McpEntry {
  /** Name to use in the client's `mcpServers` map. */
  name: string;
  /** JSON text of the entry value. Tokens appear as the placeholder `<invitation>`. */
  json: string;
}

export interface ConnectEntries {
  /** Absent for a hosted workspace. */
  stdio?: McpEntry;
  http: McpEntry;
}

export type AuditKind = 'list' | 'call' | 'method' | 'identity' | 'refresh' | 'approval';

export interface AuditQuery {
  kind?: AuditKind;
  tool?: string;
  server?: string;
  /** Maximum rows to return. */
  limit?: number;
}

export interface AuditRow {
  ts: string;
  kind: AuditKind;
  alias?: string;
  tool?: string;
  verdict?: 'ALLOW' | 'DENY';
  reasons: string[];
  fingerprint?: string;
  diff?: ToolDiffEntry[];
}

/** One gateway event as relayed to browsers: five fields, no arguments and no token text. */
export interface LiveEvent {
  kind: string;
  ts: string;
  alias?: string;
  tool?: string;
  reason?: string;
}

export type LiveStatus = 'idle' | 'connecting' | 'connected' | 'unauthorized' | 'disconnected';

export interface LiveSourceStatus {
  status: LiveStatus;
  /** Display form of the configured gateway URL, without userinfo or query. */
  url?: string;
}

export interface LiveSource {
  /** Validates the URL, mints its own events invitation, and starts reading. */
  configure(url: string, session?: string): Promise<LiveSourceStatus>;
  disconnect(): Promise<LiveSourceStatus>;
  status(): Promise<LiveSourceStatus>;
  /** Registers a listener; returns an unsubscribe function. Events carry five fields only. */
  subscribe(fn: (e: LiveEvent) => void): Promise<() => void>;
}

export interface UsageRow {
  invitationId: string;
  revocationId: string;
  used: number;
  maxCalls: number;
}

// ---- Human approval (spec human-approval). Routes: APPROVAL_ROUTES. ----

/** `tool` is `alias/tool` or `alias/*`. `resourcePrefix` is an absolute normalized path ending in `/`. */
export interface ApprovalRule {
  tool: string;
  resourcePrefix?: string;
  /** Opt in to a redacted argument preview in the approvals list. */
  preview?: boolean;
}

export interface ApprovalSettings {
  rules: ApprovalRule[];
  /** Longest hold in ms (1000 to 120000, default 15000). */
  holdMs: number;
  /** How long a lapsed request stays decidable in ms (5000 to 300000, default 60000). */
  graceMs: number;
  /** Held plus lapsed requests allowed at once (1 to 100, default 20). */
  maxPending: number;
}

export type ApprovalState = 'held' | 'lapsed';
export type ApprovalDecision = 'allow' | 'deny';

/** Names only. `resource` and `preview` appear in the approvals list response and nowhere else. */
export interface PendingApprovalView {
  id: string;
  alias: string;
  tool: string;
  resource?: string;
  argNames: string[];
  /** Only when the matching rule sets `preview`. Redacted: never a full value. */
  preview?: Record<string, string>;
  state: ApprovalState;
  /** Milliseconds until the hold lapses (held) or the request expires (lapsed). */
  expiresInMs: number;
}

export interface ApprovalListView {
  pending: PendingApprovalView[];
}

export interface ApprovalDecisionView {
  id: string;
  decision: ApprovalDecision;
}

/**
 * The ConsoleBackend member behind the approvals routes. Rejects with ConsoleError:
 * `not_found` (unknown id, another workspace's id, expired), `conflict` (already decided),
 * `invalid_input` (bad settings).
 */
export interface ApprovalsPort {
  list(): Promise<ApprovalListView>;
  decide(id: string, decision: ApprovalDecision): Promise<ApprovalDecisionView>;
  getSettings(): Promise<ApprovalSettings>;
  setSettings(settings: ApprovalSettings): Promise<ApprovalSettings>;
}

/** Method and path pairs, `:id` is a path parameter. Server and UI tests both read this table. */
export const APPROVAL_ROUTES = {
  list: { method: 'GET', path: '/api/approvals' },
  decide: { method: 'POST', path: '/api/approvals/:id/decision' },
  getRules: { method: 'GET', path: '/api/approvals/rules' },
  setRules: { method: 'PUT', path: '/api/approvals/rules' },
} as const;
