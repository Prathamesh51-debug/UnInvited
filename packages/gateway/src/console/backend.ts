import type {
  AddHttpServer,
  AuditQuery,
  AuditRow,
  ConnectEntries,
  CreateInvitation,
  CreatedInvitation,
  InvitationView,
  LiveSource,
  NarrowInvitation,
  ServerView,
  StdioInput,
  StdioProposal,
  ToolView,
  UsageRow,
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
  approveIdentity(alias: string, expectedId: string): Promise<void>;
  approveTool(alias: string, tool: string, expectedFingerprint: string): Promise<ToolView>;
  listInvitations(): Promise<InvitationView[]>;
  /** The only methods that return token text are createInvitation and narrowInvitation. */
  createInvitation(input: CreateInvitation): Promise<CreatedInvitation>;
  narrowInvitation(input: NarrowInvitation): Promise<CreatedInvitation>;
  revokeInvitation(id: string): Promise<InvitationView>;
  connectEntries(): Promise<ConnectEntries>;
  auditHistory(query: AuditQuery): Promise<AuditRow[]>;
  readonly live: LiveSource;
  usage(): Promise<UsageRow[]>;
}
