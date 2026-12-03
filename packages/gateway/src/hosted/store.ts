import type { ApprovalSettings, InvitationRuleSummary } from '../console/types.js';
import type { RevocationStore } from '../revocation-store.js';
import type { UsageStore } from '../usage-store.js';
import type { WebhookDefinition } from '../webhooks/types.js';
import { StoreValueError, assertNoNul, assertWorkspaceId } from './store-validation.js';

export { StoreValueError };

/**
 * Rejects any string that contains a NUL byte (`\u0000`).  Used by both the memory and SQLite stores
 * to guard every stored string; node:sqlite would otherwise silently truncate TEXT binds at the first NUL.
 * For workspace ids use `assertWorkspaceId` from `store-validation.ts` instead.
 */
export function validateString(s: string, what: string): void {
  assertNoNul(s, what);
}

export { assertWorkspaceId };

/**
 * Hosted-mode workspace storage. All data access goes through `scope(id)`, a handle bound to one
 * workspace, so no data method can name another workspace. The only cross-workspace methods are the
 * operator-level `create` (cap check), `find`, `count`, `expireIdle`, and `close`.
 *
 * Stored secrets: `keyHash` is an HMAC (never the workspace key); `sealedRootKey` and sealed header
 * values are envelopes from `crypto.ts`. Everything else is plain, secret-free data.
 */

export interface NewWorkspace {
  id: string;
  keyHash: string;
  sealedRootKey: string;
  rootPublic: string;
  session: string;
  createdAtMs: number;
}

export interface WorkspaceRecord extends NewWorkspace {
  lastSeenMs: number;
  demoChanged: boolean;
}

export interface StoredServer {
  alias: string;
  url: string;
  /** Header name to sealed envelope. */
  headers: Record<string, string>;
}

export interface StoredConfig {
  servers: StoredServer[];
  /** alias/tool key to `{ arg }`, grouped by server alias. */
  resources: Record<string, Record<string, { arg: string }>>;
  /** Human-approval settings. Absent in old rows: no rules, default limits. */
  approvals?: ApprovalSettings;
}

/** Secret-free invitation registry row: no token text. */
export interface RegistryRow {
  id: string;
  label: string;
  createdAtMs: number;
  expiresAtMs: number;
  tools: string[];
  prefixes: string[];
  rules: InvitationRuleSummary;
  parentId?: string;
  revocationIds: string[];
  /** Per-block call budgets, for usage reads. */
  budgets?: Array<{ revocationId: string; maxCalls: number }>;
}

/** Default per-workspace webhook cap (`WS_MAX_WEBHOOKS`). Stores enforce it; the backend checks first to report `too_many`. */
export const DEFAULT_MAX_WEBHOOKS = 10;

/** Thrown by `webhooks.put` when adding a new webhook would exceed the store's cap. Replacing an existing id is allowed. */
export class WebhookQuotaError extends Error {
  readonly limit: number;
  constructor(limit: number) {
    super(`workspace already has ${limit} webhooks`);
    this.name = 'WebhookQuotaError';
    this.limit = limit;
  }
}

/** Per-workspace webhook storage. `secretSealed` is already sealed by the caller (`purpose: 'webhook'`). */
export interface WebhookData {
  list(): Promise<WebhookDefinition[]>;
  /** Inserts or replaces by id; rejects with `WebhookQuotaError` when a new id would exceed `limit`. */
  put(def: WebhookDefinition): Promise<void>;
  /** Disables an existing active webhook. Missing and already disabled ids are unchanged. */
  markDisabled(id: string, atMs: number): Promise<void>;
  /** Removing an unknown id is a no-op. */
  remove(id: string): Promise<void>;
  /** Number of webhooks stored for this workspace. */
  count(): Promise<number>;
  /** The cap `put` enforces, for the backend's `too_many` check. */
  readonly limit: number;
}

export interface WorkspaceData {
  touch(nowMs: number): Promise<void>;
  setKeyHash(hash: string): Promise<void>;
  /** Removes every row of this workspace, including its record. Later calls on the handle reject. */
  delete(): Promise<void>;
  config: { load(): Promise<StoredConfig>; save(c: StoredConfig): Promise<void> };
  lock: { read(): Promise<string | undefined>; write(text: string): Promise<void> };
  registry: { list(): Promise<RegistryRow[]>; put(r: RegistryRow): Promise<void> };
  usage: UsageStore;
  revocations: RevocationStore;
  /** Bounded: keeps the newest rows only. `recent` returns up to `limit` newest lines, oldest first. */
  audit: { append(line: string): Promise<void>; recent(limit: number): Promise<string[]> };
  webhooks: WebhookData;
  setDemoChanged(v: boolean): Promise<void>;
}

export interface WorkspaceStore {
  /** Atomic cap check and insert. `full` when `count() >= cap`; rejects on a duplicate id. */
  create(rec: NewWorkspace, cap: number): Promise<'ok' | 'full'>;
  find(id: string): Promise<WorkspaceRecord | undefined>;
  scope(id: string): WorkspaceData;
  count(): Promise<number>;
  /** Deletes every workspace whose `lastSeenMs` is before `beforeMs`; returns how many. */
  expireIdle(beforeMs: number): Promise<number>;
  close(): Promise<void>;
}

export class WorkspaceGoneError extends Error {
  constructor() {
    super('workspace does not exist');
    this.name = 'WorkspaceGoneError';
  }
}
