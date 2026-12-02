import type {
  AddHttpServer,
  ApprovalsPort,
  AuditQuery,
  AuditRow,
  ConnectEntries,
  CreateInvitation,
  CreatedInvitation,
  CreatedWebhook,
  CreateWebhook,
  InvitationView,
  LiveSource,
  NarrowInvitation,
  ResourceMapping,
  ServerView,
  StdioInput,
  StdioProposal,
  ToolView,
  UsageRow,
  WebhookView,
  WorkspaceInfo,
} from './types.js';

export { ConsoleError } from './types.js';

/**
 * Everything the console API reads or changes. Every method is async and no signature names a
 * file-system type, so a hosted, database-backed backend can implement it. Methods reject with
 * ConsoleError for expected failures.
 */
export interface ConsoleBackend {
  info(): Promise<WorkspaceInfo>;
  listServers(): Promise<ServerView[]>;
  refreshServer(alias: string): Promise<ServerView>;
  addHttpServer(input: AddHttpServer): Promise<ServerView>;
  removeServer(alias: string): Promise<void>;
  proposeStdioServer(input: StdioInput): Promise<StdioProposal>;
  confirmStdioServer(proposalId: string, commandLine: string): Promise<ServerView>;
  listTools(alias: string): Promise<ToolView[]>;
  /** Resource-argument mappings of one server, sorted by tool. `not_found` for an unknown alias. */
  listResourceMappings(alias: string): Promise<ResourceMapping[]>;
  /** Sets or replaces the mapping. `invalid_input` for a bad tool or argument name, `not_found` for an unknown alias. */
  setResourceMapping(alias: string, tool: string, arg: string): Promise<ResourceMapping>;
  /** Removes the mapping, so the tool is denied again. `not_found` if the alias or mapping does not exist. */
  removeResourceMapping(alias: string, tool: string): Promise<void>;
  approveIdentity(alias: string, expectedId: string): Promise<void>;
  /** Rejects `risk_not_accepted` for a high-severity scanner finding unless `acceptRisk` is exactly `true`. */
  approveTool(alias: string, tool: string, expectedFingerprint: string, acceptRisk?: boolean): Promise<ToolView>;
  listInvitations(): Promise<InvitationView[]>;
  /** The only methods that return token text are createInvitation and narrowInvitation. */
  createInvitation(input: CreateInvitation): Promise<CreatedInvitation>;
  narrowInvitation(input: NarrowInvitation): Promise<CreatedInvitation>;
  revokeInvitation(id: string): Promise<InvitationView>;
  connectEntries(): Promise<ConnectEntries>;
  auditHistory(query: AuditQuery): Promise<AuditRow[]>;
  readonly live: LiveSource;
  usage(): Promise<UsageRow[]>;
  /** Human approval of held calls and the rules that hold them. */
  readonly approvals: ApprovalsPort;
  /** Webhooks without secrets. */
  listWebhooks(): Promise<WebhookView[]>;
  /** The only method that returns a webhook secret. `policy_denied` or `invalid_input` for a bad URL, `too_many` at the limit. */
  createWebhook(input: CreateWebhook): Promise<CreatedWebhook>;
  /** `not_found` for an unknown id. */
  removeWebhook(id: string): Promise<void>;
}
