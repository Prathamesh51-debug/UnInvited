import { createMemoryRevocationStore, type RevocationStore } from '../revocation-store.js';
import { createMemoryUsageStore, type UsageStore } from '../usage-store.js';
import type { WebhookDefinition } from '../webhooks/types.js';
import {
  DEFAULT_MAX_WEBHOOKS,
  StoreValueError,
  WebhookQuotaError,
  WorkspaceGoneError,
  type NewWorkspace,
  type RegistryRow,
  type StoredConfig,
  type WorkspaceData,
  type WorkspaceRecord,
  type WorkspaceStore,
} from './store.js';
import { assertNoNul, assertWorkspaceId, isWorkspaceId } from './store-validation.js';

export const DEFAULT_AUDIT_ROWS = 1000;

export interface MemoryStoreOptions {
  /** Newest audit lines kept per workspace (`WS_AUDIT_ROWS`). */
  auditRows?: number;
  /** Webhooks kept per workspace (`WS_MAX_WEBHOOKS`). Default 10. */
  maxWebhooks?: number;
}

interface Bucket {
  rec: WorkspaceRecord;
  config: StoredConfig;
  lock: string | undefined;
  registry: Map<string, RegistryRow>;
  usage: UsageStore;
  revocations: RevocationStore;
  audit: string[];
  webhooks: Map<string, WebhookDefinition>;
}

export function createMemoryWorkspaceStore(options: MemoryStoreOptions = {}): WorkspaceStore {
  const auditRows = options.auditRows ?? DEFAULT_AUDIT_ROWS;
  if (!Number.isSafeInteger(auditRows) || auditRows < 1) throw new RangeError('auditRows must be a positive integer');
  const maxWebhooks = options.maxWebhooks ?? DEFAULT_MAX_WEBHOOKS;
  if (!Number.isSafeInteger(maxWebhooks) || maxWebhooks < 1) throw new RangeError('maxWebhooks must be a positive integer');
  const buckets = new Map<string, Bucket>();
  let closed = false;

  const alive = (id: string): Bucket => {
    const b = closed || !isWorkspaceId(id) ? undefined : buckets.get(id);
    if (b === undefined) throw new WorkspaceGoneError();
    return b;
  };
  /** Runs `fn` against the workspace as a rejected promise on failure, so every method is async-safe. */
  const act = <T>(id: string, fn: (b: Bucket) => T): Promise<T> => {
    try {
      return Promise.resolve(fn(alive(id)));
    } catch (e) {
      return Promise.reject(e);
    }
  };

  function scope(id: string): WorkspaceData {
    const keyed = (k: string, what: string): Promise<Bucket> =>
      act(id, (b) => {
        assertNoNul(k, what);
        return b;
      });
    const usage: UsageStore = {
      increment: (k) => keyed(k, 'usage key').then((b) => b.usage.increment(k)),
      release: (k) => keyed(k, 'usage key').then((b) => b.usage.release(k)),
      peek: (k) => keyed(k, 'usage key').then((b) => b.usage.peek(k)),
      reset: (k) => keyed(k, 'usage key').then((b) => b.usage.reset(k)),
    };
    const revocations: RevocationStore = {
      revoke: (k) => keyed(k, 'revocation id').then((b) => b.revocations.revoke(k)),
      isRevoked: (k) => keyed(k, 'revocation id').then((b) => b.revocations.isRevoked(k)),
    };
    return {
      touch: (nowMs) => act(id, (b) => void (b.rec.lastSeenMs = nowMs)),
      setKeyHash: (hash) =>
        act(id, (b) => {
          assertNoNul(hash, 'key hash');
          b.rec.keyHash = hash;
        }),
      delete: () => act(id, () => void buckets.delete(id)),
      config: {
        load: () => act(id, (b) => structuredClone(b.config)),
        save: (c) =>
          act(id, (b) => {
            assertNoNul(c, 'config');
            b.config = structuredClone(c);
          }),
      },
      lock: {
        read: () => act(id, (b) => b.lock),
        write: (text) =>
          act(id, (b) => {
            assertNoNul(text, 'lock text');
            b.lock = text;
          }),
      },
      registry: {
        list: () => act(id, (b) => [...b.registry.values()].map((r) => structuredClone(r))),
        put: (r) =>
          act(id, (b) => {
            assertNoNul(r, 'registry row');
            b.registry.set(r.id, structuredClone(r));
          }),
      },
      usage,
      revocations,
      audit: {
        append: (line) =>
          act(id, (b) => {
            assertNoNul(line, 'audit line');
            b.audit.push(line);
            if (b.audit.length > auditRows) b.audit.splice(0, b.audit.length - auditRows);
          }),
        recent: (limit) =>
          act(id, (b) => {
            const n = Math.max(0, Math.floor(limit));
            return n === 0 ? [] : b.audit.slice(-n);
          }),
      },
      webhooks: {
        limit: maxWebhooks,
        list: () => act(id, (b) => [...b.webhooks.values()].map((w) => structuredClone(w))),
        put: (def) =>
          act(id, (b) => {
            assertNoNul(def, 'webhook');
            if (def.id === '') throw new StoreValueError('webhook id', 'must not be empty');
            if (!b.webhooks.has(def.id) && b.webhooks.size >= maxWebhooks) throw new WebhookQuotaError(maxWebhooks);
            b.webhooks.set(def.id, structuredClone(def));
          }),
        markDisabled: (wid, atMs) =>
          act(id, (b) => {
            assertNoNul(wid, 'webhook id');
            const def = b.webhooks.get(wid);
            if (def !== undefined && def.disabledAtMs === undefined) def.disabledAtMs = atMs;
          }),
        remove: (wid) =>
          act(id, (b) => {
            assertNoNul(wid, 'webhook id');
            b.webhooks.delete(wid);
          }),
        count: () => act(id, (b) => b.webhooks.size),
      },
      setDemoChanged: (v) => act(id, (b) => void (b.rec.demoChanged = v)),
    };
  }

  return {
    create(rec: NewWorkspace, cap: number) {
      // Check and insert in one synchronous step: atomic within the event loop.
      if (closed) return Promise.reject(new WorkspaceGoneError());
      try {
        assertWorkspaceId(rec.id);
        assertNoNul([rec.keyHash, rec.sealedRootKey, rec.rootPublic, rec.session], 'workspace record');
      } catch (e) {
        return Promise.reject(e);
      }
      if (buckets.has(rec.id)) return Promise.reject(new Error('workspace id already exists'));
      if (buckets.size >= cap) return Promise.resolve('full' as const);
      buckets.set(rec.id, {
        rec: { ...rec, lastSeenMs: rec.createdAtMs, demoChanged: false },
        config: { servers: [], resources: {} },
        lock: undefined,
        registry: new Map(),
        usage: createMemoryUsageStore(),
        revocations: createMemoryRevocationStore(),
        audit: [],
        webhooks: new Map(),
      });
      return Promise.resolve('ok' as const);
    },
    find: (id) => {
      const b = closed || !isWorkspaceId(id) ? undefined : buckets.get(id);
      return Promise.resolve(b === undefined ? undefined : { ...b.rec });
    },
    scope,
    count: () => Promise.resolve(buckets.size),
    expireIdle(beforeMs) {
      let n = 0;
      for (const [id, b] of buckets) {
        if (b.rec.lastSeenMs < beforeMs) {
          buckets.delete(id);
          n++;
        }
      }
      return Promise.resolve(n);
    },
    close() {
      closed = true;
      buckets.clear();
      return Promise.resolve();
    },
  };
}
