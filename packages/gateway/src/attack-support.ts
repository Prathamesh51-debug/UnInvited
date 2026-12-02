// Internals the attack suite (`@uninvited/scenarios`) drives in-process: the approval gate and its
// memory store, the hosted connector, fetch, policy and address classifier, the memory workspace
// store, and the webhook dispatcher. Kept off the main index so normal imports do not grow.
export { createApprovalGate } from './approval/gate.js';
export { createMemoryApprovalStore } from './approval/memory-store.js';
export type { ApprovalGate, ApprovalSettings, ApprovalStore, PendingRecord } from './approval/types.js';
export { createHostedApprovals } from './hosted/approvals.js';
export { createHostedConnector, createHostedFetch } from './hosted/connector.js';
export type { HttpsRequestImpl } from './hosted/connector.js';
export { createHostedPolicy } from './hosted/policy.js';
export { classifyAddress } from './hosted/ssrf.js';
export { createMemoryWorkspaceStore } from './hosted/memory-store.js';
export { npxPinWarning } from './pin-defaults.js';
export type { PinWarning } from './pin-defaults.js';
export { createWebhookDispatcher } from './webhooks/dispatcher.js';
export type { WebhookDefinition } from './webhooks/types.js';
