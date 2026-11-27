// Hosted-mode entry point (`@uninvited/gateway/hosted`). Kept out of the main index so the stdio and
// CLI paths never load node:sqlite.
export { createHostedBackend, createHostedWorkspace, DEFAULT_QUOTAS, DEMO_DEFAULT_ALIAS, DEMO_SERVER_URL } from './backend.js';
export type { HostedBackend, HostedBackendOptions, HostedDemo, HostedQuotas, NewHostedWorkspace } from './backend.js';
export { createHostedConsoleRoutes } from './console-routes.js';
export type { HostedConsoleRoutesOptions } from './console-routes.js';
export { createHostedPolicy } from './policy.js';
export type { HostedUpstreamPolicy } from './policy.js';
export { createHostedConnector } from './connector.js';
export type { HostedConnectorDeps } from './connector.js';
export { createMemoryTrackerStore, createSqliteTrackerStore, MAX_HISTORY_ROWS_PER_SERVER } from './tracker-store.js';
export type {
  NewTrackerHistoryRow,
  TrackerChangedTool,
  TrackerHistoryRow,
  TrackerHistoryStore,
  TrackerSnapshotEntry,
} from './tracker-store.js';
// Re-exported so dashboard-server's tracker needs no direct @uninvited/core dependency.
export { diffTools, fingerprintTool } from '@uninvited/core';
export type { FieldChange, ToolDefinition } from '@uninvited/core';
export { createMemoryWorkspaceStore } from './memory-store.js';
export { createSqliteWorkspaceStore } from './sqlite-store.js';
export {
  CryptoError,
  MASTER_KEY_VAR,
  deriveSubkeys,
  hashWorkspaceKey,
  parseWorkspaceKey,
  rotateWorkspaceKey,
  verifyWorkspaceKey,
} from './crypto.js';
export type { Subkeys } from './crypto.js';
export { createHostedApprovals } from './approvals.js';
export type { HostedApprovals, HostedApprovalsOptions } from './approvals.js';
export { createWorkspaceGateways } from './workspace-gateways.js';
export type { WorkspaceGateways, WorkspaceGatewaysOptions } from './workspace-gateways.js';
export type { WorkspaceData, WorkspaceRecord, WorkspaceStore } from './store.js';
export { matchRoute, errorResult } from '../console/routes.js';
export { BodyError, readJsonBody } from '../console/http.js';
export type { RouteDef } from '../console/http.js';
export { ConsoleError } from '../console/types.js';
export { createMcpHandler } from '../http-serve.js';
export type { GatewayEvent, GatewayEvents } from '../events.js';
