// Per-workspace gateways for hosted mode: built lazily, bounded (LRU), rebuilt when the workspace
// changes, closed on eviction, expiry and shutdown.
//
// Each gateway reads only its own workspace's data handle (`store.scope(id)`): lock, usage, revocations,
// audit, config. The authority check uses that workspace's root public key and its stored random
// `session` (design: the stateless transport supplies no session, so an invitation that carries a
// session fact works only if it equals this value). Isolation does not rely on the session: every
// workspace has its own root key, so a token from another workspace fails signature verification.
//
// A store error during an authority check denies the call (invariant 14, in createAuthorityCheck).
import type { Authority } from '@uninvited/authority';
import { createApprovalGate } from '../approval/gate.js';
import { createMemoryApprovalStore } from '../approval/memory-store.js';
import type { ApprovalStore } from '../approval/types.js';
import type { AuditSink } from '../audit.js';
import { createAuthorityCheck } from '../authority-check.js';
import type { GatewayConfig } from '../config.js';
import { createGatewayEvents } from '../events.js';
import type { GatewayEvents } from '../events.js';
import { currentBearerToken } from '../http-serve.js';
import { parseLock, serializeLock } from '../lockfile.js';
import type { LockFile } from '../lockfile.js';
import { createGateway } from '../proxy.js';
import type { Gateway, LockStore } from '../proxy.js';
import { PolicyError } from '../upstream-policy.js';
import type { UpstreamConnector } from '../upstream.js';
import { DEMO_SERVER_URL } from './backend.js';
import type { HostedDemo } from './backend.js';
import { createHostedApprovals } from './approvals.js';
import { createHostedConnector, createHostedFetch } from './connector.js';
import { open } from './crypto.js';
import type { Subkeys } from './crypto.js';
import type { WorkspaceData, WorkspaceStore } from './store.js';
import { attachWebhooks } from '../webhooks/attach.js';
import { createWebhookDispatcher } from '../webhooks/dispatcher.js';
import type { WebhookDispatcherDeps } from '../webhooks/dispatcher.js';

export const DEFAULT_MAX_LIVE_GATEWAYS = 32;
export const DEFAULT_MAX_EVENT_BUSES = 256;

/** Hosted guard constants passed into every workspace gateway's config (taint stays off). */
const HOSTED_SECRET_GUARD = { enabled: true, allowTools: [] as string[] };
const HOSTED_LINK_GUARD = { mode: 'images' as const, allowHosts: [] as string[] };

export interface WorkspaceGatewaysOptions {
  store: WorkspaceStore;
  keys: Subkeys;
  authority: Authority;
  /** Live gateways kept at once. Default 32. The least recently used is closed first. */
  maxLive?: number;
  /** Event buses kept at once (they survive gateway rebuilds). Default 256. */
  maxEventBuses?: number;
  /** A gateway unused for this long is closed by `sweep()`. Default: never. */
  idleMs?: number;
  /** Connector for https upstreams. Default: the pinned hosted connector. Tests inject a stub. */
  baseConnector?: UpstreamConnector;
  demo?: HostedDemo;
  /** Fetch for webhook delivery. Default: the DNS-pinned createHostedFetch(). Tests inject a stub. */
  webhookFetch?: typeof fetch;
  /** Test overrides for each workspace's webhook dispatcher (clock, sleep, limits). */
  webhookDispatcher?: Partial<WebhookDispatcherDeps>;
  now?: () => Date;
  /** Reads the clock for idle tracking, in ms. Default `Date.now`. */
  clockMs?: () => number;
}

export interface WorkspaceGateways {
  /** The cached gateway, built on first use. `undefined` when the workspace does not exist. */
  get(id: string): Promise<Gateway | undefined>;
  /** Event bus of a workspace; survives rebuilds, bounded in count. */
  events(id: string): GatewayEvents;
  /**
   * The workspace's pending-approval store, shared by its gateway's gate and its console backend.
   * Cleared and replaced whenever the gateway closes, so holds never outlive it.
   */
  approvals(id: string): ApprovalStore;
  /** Config, lock, mapping or demo flag changed: the next `get` builds a fresh gateway. Use as `onChange`. */
  invalidate(id: string): void;
  /** Closes and forgets one workspace's gateway and event bus (expiry, deletion). */
  evict(id: string): Promise<void>;
  /** Closes gateways idle longer than `idleMs`; returns how many. */
  sweep(): Promise<number>;
  /** Live gateway count. */
  readonly size: number;
  close(): Promise<void>;
}

interface Entry {
  id: string;
  store: ApprovalStore;
  gateway: Promise<Gateway | undefined>;
  /** Teardown for per-gateway attachments (webhook dispatcher); run once when the entry closes. */
  cleanups: Array<() => Promise<void>>;
  lastUsedMs: number;
}

export function createWorkspaceGateways(o: WorkspaceGatewaysOptions): WorkspaceGateways {
  const maxLive = o.maxLive !== undefined && o.maxLive >= 1 ? Math.floor(o.maxLive) : DEFAULT_MAX_LIVE_GATEWAYS;
  const maxBuses = o.maxEventBuses !== undefined && o.maxEventBuses >= 1 ? Math.floor(o.maxEventBuses) : DEFAULT_MAX_EVENT_BUSES;
  const clock = o.clockMs ?? Date.now;
  const now = o.now ?? (() => new Date());
  const baseConnector = o.baseConnector ?? createHostedConnector();
  const webhookFetch = o.webhookFetch ?? createHostedFetch();
  // Map order is recency order: first key is the least recently used.
  const live = new Map<string, Entry>();
  const buses = new Map<string, GatewayEvents>();
  const stores = new Map<string, ApprovalStore>();
  let closed = false;

  function storeFor(id: string): ApprovalStore {
    let s = stores.get(id);
    if (s === undefined) {
      s = createMemoryApprovalStore(id, { now: () => clock() });
      stores.set(id, s);
      if (stores.size > maxBuses) {
        // Only stores without a live gateway are dropped; they hold no gate.
        for (const k of [...stores.keys()]) {
          if (stores.size <= maxBuses) break;
          if (k !== id && !live.has(k)) stores.delete(k);
        }
      }
    }
    return s;
  }

  function eventsFor(id: string): GatewayEvents {
    let bus = buses.get(id);
    if (bus !== undefined) {
      buses.delete(id);
    } else {
      bus = createGatewayEvents();
    }
    buses.set(id, bus);
    if (buses.size > maxBuses) {
      // Drop the least recently used buses that have no live gateway; a bus in use keeps its subscribers.
      for (const k of [...buses.keys()]) {
        if (buses.size <= maxBuses) break;
        if (k !== id && !live.has(k)) buses.delete(k);
      }
    }
    return bus;
  }

  function connectorFor(id: string): UpstreamConnector {
    return async (server, baseDir) => {
      if (server.transport !== 'http') throw new PolicyError('scheme_denied', 'hosted mode does not run stdio upstreams');
      if (o.demo !== undefined && server.url === DEMO_SERVER_URL) {
        const rec = await o.store.find(id);
        return o.demo.connect(rec?.demoChanged === true);
      }
      const mine = (await o.store.scope(id).config.load()).servers.find((s) => s.alias === server.alias);
      const headers: Record<string, string> = {};
      for (const [name, sealed] of Object.entries(mine?.headers ?? {})) {
        headers[name] = open(o.keys, { purpose: 'hdr', workspaceId: id, label: `${server.alias}|${name}` }, sealed);
      }
      return baseConnector({ alias: server.alias, transport: 'http', url: server.url, headers }, baseDir);
    };
  }

  async function build(id: string, approvalStore: ApprovalStore, cleanups: Array<() => Promise<void>>): Promise<Gateway | undefined> {
    const rec = await o.store.find(id);
    if (rec === undefined) return undefined;
    const data = o.store.scope(id);
    const stored = await data.config.load();
    const config: GatewayConfig = {
      version: 1,
      lockfile: '',
      auditLog: '',
      authority: 'required',
      resources: stored.resources,
      servers: stored.servers.map((s) => ({ alias: s.alias, transport: 'http' as const, url: s.url })),
      baseDir: '/uninvited-hosted',
      // Hosted guards are constants: secret guard on, images removed, taint off (no `taint` key).
      secretGuard: HOSTED_SECRET_GUARD,
      linkGuard: HOSTED_LINK_GUARD,
    };
    const b = o.authority.biscuit;
    const hex = rec.rootPublic.startsWith('ed25519/') ? rec.rootPublic.slice('ed25519/'.length) : rec.rootPublic;
    const rootPublicKey = b.PublicKey.fromString(hex, b.SignatureAlgorithm.Ed25519);
    const lockStore: LockStore = {
      async read(): Promise<LockFile> {
        const text = await data.lock.read();
        return text === undefined ? { version: 1, servers: {} } : parseLock(text);
      },
      write: (lock) => data.lock.write(serializeLock(lock)),
    };
    const audit: AuditSink = {
      async write(e) {
        try {
          await data.audit.append(JSON.stringify(e));
        } catch {
          process.stderr.write('uninvited: audit write failed\n');
        }
      },
    };
    const events = eventsFor(id);
    cleanups.push(attachWorkspaceWebhooks(id, data, events));
    const approvalGate = createApprovalGate({
      store: approvalStore,
      rules: createHostedApprovals({ workspaceId: id, data, store: approvalStore, now }).rules,
      resources: stored.resources,
      events,
      audit,
      now: () => clock(),
    });
    const gateway = createGateway({
      hosted: true,
      config,
      connector: connectorFor(id),
      lockStore,
      audit,
      events,
      approvalGate,
      now,
      narrow: {
        authority: o.authority,
        rootPublicKey,
        getToken: currentBearerToken,
        session: rec.session,
        now,
        usageStore: data.usage,
        revocationStore: data.revocations,
      },
      authority: createAuthorityCheck({
        authority: o.authority,
        rootPublicKey,
        resources: stored.resources,
        getToken: currentBearerToken,
        session: rec.session,
        now,
        usageStore: data.usage,
        revocationStore: data.revocations,
      }),
    });
    try {
      await gateway.start();
    } catch (e) {
      await gateway.close().catch(() => undefined);
      await runCleanups(cleanups);
      throw e;
    }
    return gateway;
  }

  /**
   * One dispatcher per workspace gateway, subscribed to that workspace's bus. The list is read from the
   * store per event, so it reflects stored webhooks; a webhook change also rebuilds the gateway
   * (invalidate), which closes this dispatcher and builds a fresh one. The secret is opened only inside
   * resolveSecret, and onDisable persists disabledAtMs.
   */
  function attachWorkspaceWebhooks(id: string, data: WorkspaceData, events: GatewayEvents): () => Promise<void> {
    const dispatcher = createWebhookDispatcher({
      ...o.webhookDispatcher,
      fetchImpl: webhookFetch,
      resolveSecret: (def) => open(o.keys, { purpose: 'webhook', workspaceId: id, label: def.id }, def.secretSealed),
      isActive: async (def) => {
        try {
          return (await data.webhooks.list()).some((row) => row.id === def.id && row.disabledAtMs === undefined);
        } catch {
          return false;
        }
      },
      onDisable: (webhookId, atMs) => {
        void data.webhooks.markDisabled(webhookId, atMs).catch(() => undefined);
      },
    });
    const detach = attachWebhooks(events, () => data.webhooks.list(), dispatcher);
    return async () => {
      detach();
      await dispatcher.close();
    };
  }

  async function runCleanups(list: Array<() => Promise<void>>): Promise<void> {
    const todo = list.splice(0);
    await Promise.all(todo.map((c) => c().catch(() => undefined)));
  }

  async function closeEntry(e: Entry): Promise<void> {
    if (stores.get(e.id) === e.store) stores.delete(e.id);
    const g = await e.gateway.catch(() => undefined);
    await runCleanups(e.cleanups);
    await g?.close().catch(() => undefined);
    await e.store.clear().catch(() => undefined);
  }

  async function trim(): Promise<void> {
    while (live.size > maxLive) {
      const oldest = live.keys().next().value as string;
      const e = live.get(oldest)!;
      live.delete(oldest);
      await closeEntry(e);
    }
  }

  return {
    async get(id) {
      if (closed) return undefined;
      let e = live.get(id);
      if (e !== undefined) {
        live.delete(id);
      } else {
        const store = storeFor(id);
        const cleanups: Array<() => Promise<void>> = [];
        const gateway = build(id, store, cleanups);
        e = { id, store, gateway, cleanups, lastUsedMs: clock() };
        // A failed build is not cached: the next call retries.
        const fresh = e;
        gateway.then(
          (g) => {
            if (g === undefined && live.get(id) === fresh) live.delete(id);
          },
          () => {
            if (live.get(id) === fresh) live.delete(id);
          },
        );
      }
      e.lastUsedMs = clock();
      live.set(id, e);
      await trim();
      return e.gateway;
    },
    events: eventsFor,
    approvals: storeFor,
    invalidate(id) {
      const e = live.get(id);
      if (e === undefined) return;
      live.delete(id);
      void closeEntry(e);
    },
    async evict(id) {
      const e = live.get(id);
      live.delete(id);
      buses.delete(id);
      const idle = stores.get(id);
      stores.delete(id);
      if (e !== undefined) await closeEntry(e);
      else await idle?.clear().catch(() => undefined);
    },
    async sweep() {
      if (o.idleMs === undefined) return 0;
      const cutoff = clock() - o.idleMs;
      let n = 0;
      for (const [id, e] of [...live]) {
        if (e.lastUsedMs < cutoff) {
          live.delete(id);
          await closeEntry(e);
          n++;
        }
      }
      return n;
    },
    get size() {
      return live.size;
    },
    async close() {
      closed = true;
      const all = [...live.values()];
      live.clear();
      buses.clear();
      const rest = [...stores.values()];
      stores.clear();
      await Promise.all([...all.map(closeEntry), ...rest.map((s) => s.clear().catch(() => undefined))]);
    },
  };
}
