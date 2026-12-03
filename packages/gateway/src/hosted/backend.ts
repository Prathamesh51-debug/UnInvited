// Hosted ConsoleBackend: the local console modules over one workspace's store handle.
//
// Validation stays in the shared modules (parseConfig, UpstreamPolicy, resource-mapping patterns,
// buildInvitation, fingerprint checks); this file only supplies the ports they read and write through,
// plus what hosted mode adds: sealed root key and header values, quotas, no stdio, DNS vetting.
//
// Secrets: the root private key is opened per call into a local variable and never stored, returned or
// logged. Header values are sealed at rest and opened only inside the connector. No method returns either.
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { Transport } from '@modelcontextprotocol/client';
import { generateRootKey, rootKeyFromText } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import { auditRowFromLine, AUDIT_DEFAULT_LIMIT, AUDIT_MAX_LIMIT } from '../console/local/audit.js';
import { INVITATION_PLACEHOLDER } from '../console/local/connect.js';
import { createInvitationService } from '../console/local/invitations.js';
import { toLiveEvent } from '../console/local/live.js';
import { withMutex } from '../console/local/ports.js';
import type { ConfigPort, KeyPort, LockPort, RegistryPort } from '../console/local/ports.js';
import { createServers } from '../console/local/servers.js';
import { createToolsModule } from '../console/local/tools.js';
import { createUsageReader } from '../console/local/usage.js';
import { createEmptyApprovalsPort } from '../approval/index.js';
import type { ConsoleBackend } from '../console/backend.js';
import { ConsoleError } from '../console/types.js';
import type {
  ApprovalsPort,
  AddHttpServer,
  AuditQuery,
  AuditRow,
  ConnectEntries,
  CreateInvitation,
  CreatedInvitation,
  CreatedWebhook,
  CreateWebhook,
  WebhookView,
  InvitationView,
  LiveEvent,
  LiveSource,
  NarrowInvitation,
  ResourceMapping,
  ServerView,
  ToolView,
  UsageRow,
  WorkspaceInfo,
} from '../console/types.js';
import { parseConfig } from '../config.js';
import type { LockFile } from '../lockfile.js';
import { parseLock, serializeLock } from '../lockfile.js';
import { PolicyError } from '../upstream-policy.js';
import type { UpstreamConnector } from '../upstream.js';
import { open, seal, hashWorkspaceKey, newWorkspaceKey } from './crypto.js';
import type { Subkeys } from './crypto.js';
import { createHostedConnector, defaultResolver } from './connector.js';
import type { HostedResolver } from './connector.js';
import { createHostedPolicy } from './policy.js';
import type { HostedUpstreamPolicy } from './policy.js';
import { classifyAddress } from './ssrf.js';
import type { AddressVerdict } from './ssrf.js';
import { WebhookQuotaError } from './store.js';
import type { RegistryRow, StoredConfig, WorkspaceData, WorkspaceStore } from './store.js';
import { WEBHOOK_EVENT_TYPES, WEBHOOK_FORMATS } from '../webhooks/types.js';
import type { WebhookDefinition } from '../webhooks/types.js';
import type { GatewayEvent } from '../events.js';

/** A parseConfig-valid placeholder for an empty workspace (parseConfig needs one server). Never stored or listed. */
const SENTINEL_ALIAS = 'zzempty';
const SENTINEL_URL = 'https://placeholder.invalid/';
/** What the config text shows in place of a sealed header value. The real value is opened only by the connector. */
const SEALED_SHOWN = 'sealed';
/** Passes the shared module's header check; the config port swaps it for the sealed value. Never connected to. */
const HEADER_PLACEHOLDER = 'env:UNINVITED_HOSTED_SEALED';
const BASE_DIR = path.resolve('/uninvited-hosted');
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/;
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'upgrade', 'te', 'trailer']);
const MAX_HEADERS = 20;
const MAX_HEADER_VALUE = 4096;
const ENTRY_NAME = 'uninvited';

export const DEMO_DEFAULT_ALIAS = 'demo';

/**
 * The URL the demo server is stored under. It must be an http(s) URL because `serverIdentity` (core)
 * rejects other schemes; the host does not resolve and is never connected to, since the backend's connector
 * routes this exact URL to the in-process demo.
 */
export const DEMO_SERVER_URL = 'https://demo.uninvited.invalid/crypt-files';

/** In-process demo upstream. No socket. */
export interface HostedDemo {
  connect(changeling: boolean): Promise<Transport>;
}

export interface HostedQuotas {
  servers: number;
  tools: number;
  invitations: number;
}

export const DEFAULT_QUOTAS: HostedQuotas = { servers: 5, tools: 50, invitations: 50 };

export interface HostedBackendOptions {
  store: WorkspaceStore;
  workspaceId: string;
  /** Subkeys from `deriveSubkeys(UNINVITED_MASTER_KEY)`. */
  keys: Subkeys;
  authority: Authority;
  /** Public origin, for example `https://uninvited.onrender.com`. The gateway URL is `<base>/mcp/<id>`. */
  publicBaseUrl: string;
  /** True unless the operator declared persistent storage. */
  ephemeral: boolean;
  quotas?: Partial<HostedQuotas>;
  policy?: HostedUpstreamPolicy;
  /** One call per vetting and per connection. Default: system DNS. */
  resolver?: HostedResolver;
  classify?: (ip: string) => AddressVerdict;
  /** Underlying connector for https upstreams. Default: the pinned hosted connector. Tests inject a stub. */
  connector?: UpstreamConnector;
  demo?: HostedDemo;
  /** The workspace's event bus, for the live view. */
  events?: { subscribe(fn: (e: GatewayEvent) => void): () => void };
  /** Called after any change to config, pins, mappings or the demo flag, so cached gateways rebuild. */
  onChange?: (workspaceId: string) => void;
  /** The workspace's approvals port. Default: an empty stub (no requests, no rules). */
  approvals?: ApprovalsPort;
  now?: () => Date;
}

export interface HostedBackend extends ConsoleBackend {
  /** Adds the demo upstream under `alias` (default `demo`). `policy_denied` when no demo is configured. */
  addDemoServer(alias?: string): Promise<ServerView>;
  /** Flips the demo's changeling flag; the next listing shows a changed description. */
  setDemoChanged(changed: boolean): Promise<void>;
}

const tooMany = (): ConsoleError => new ConsoleError('too_many', 429);

/** A stored definition without its sealed secret. */
function webhookView(def: WebhookDefinition): WebhookView {
  const { secretSealed: _secret, ...view } = def;
  return { ...view, subscribedTypes: [...view.subscribedTypes] };
}

function validateHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  if (headers === undefined) return {};
  const entries = Object.entries(headers);
  if (entries.length > MAX_HEADERS) throw new ConsoleError('invalid_input', 400);
  const seen = new Set<string>();
  for (const [name, value] of entries) {
    const lower = name.toLowerCase();
    if (!HEADER_NAME.test(name) || FORBIDDEN_HEADERS.has(lower) || seen.has(lower)) throw new ConsoleError('invalid_input', 400);
    seen.add(lower);
    // Hosted headers are literals. An env: reference would name the operator's environment.
    // eslint-disable-next-line no-control-regex
    if (typeof value !== 'string' || value === '' || value.length > MAX_HEADER_VALUE || /[\u0000-\u001f\u007f]/.test(value) || /^env:/i.test(value)) {
      throw new ConsoleError('invalid_input', 400);
    }
  }
  return Object.fromEntries(entries);
}

export function createHostedBackend(o: HostedBackendOptions): HostedBackend {
  const id = o.workspaceId;
  const data: WorkspaceData = o.store.scope(id);
  const now = o.now ?? (() => new Date());
  const quotas: HostedQuotas = { ...DEFAULT_QUOTAS, ...o.quotas };
  const baseUrl = o.publicBaseUrl.replace(/\/+$/, '');
  const demo = o.demo;
  const hostedPolicy = o.policy ?? createHostedPolicy();
  const resolver = o.resolver ?? defaultResolver;
  const classify = o.classify ?? classifyAddress;
  const baseConnector = o.connector ?? createHostedConnector({ policy: hostedPolicy, resolver, classify });
  const changed = (): void => o.onChange?.(id);

  const isDemoUrl = (url: URL): boolean => {
    if (demo === undefined) return false;
    try {
      return url.href === new URL(DEMO_SERVER_URL).href;
    } catch {
      return false;
    }
  };

  // The shared modules see this policy: the hosted rules, plus the one demo URL.
  const policy: HostedUpstreamPolicy = {
    ...hostedPolicy,
    checkUrl(url: URL): void {
      if (isDemoUrl(url)) return;
      hostedPolicy.checkUrl(url);
    },
  };

  const pendingHeaders = new Map<string, Record<string, string>>();

  // ---- ports -------------------------------------------------------------------------------------------

  const stored = (): Promise<StoredConfig> => data.config.load();

  function toRaw(c: StoredConfig): Record<string, unknown> {
    const servers =
      c.servers.length === 0
        ? [{ alias: SENTINEL_ALIAS, transport: 'http', url: SENTINEL_URL }]
        : c.servers.map((s) => ({
            alias: s.alias,
            transport: 'http',
            url: s.url,
            ...(Object.keys(s.headers).length === 0 ? {} : { headers: Object.fromEntries(Object.keys(s.headers).map((n) => [n, SEALED_SHOWN])) }),
          }));
    return { version: 1, servers, resources: c.resources };
  }

  const configPort: ConfigPort = {
    baseDir: BASE_DIR,
    async read() {
      return JSON.stringify(toRaw(await stored()));
    },
    async write(text) {
      const raw = JSON.parse(text) as { servers?: unknown; resources?: unknown };
      const prev = await stored();
      const servers = (Array.isArray(raw.servers) ? raw.servers : []) as Array<{ alias: string; url: string; headers?: Record<string, string> }>;
      const next: StoredConfig = {
        servers: servers
          .filter((s) => s.alias !== SENTINEL_ALIAS)
          .map((s) => {
            const old = prev.servers.find((p) => p.alias === s.alias);
            const fresh = pendingHeaders.get(s.alias);
            const headers: Record<string, string> = {};
            for (const name of Object.keys(s.headers ?? {})) {
              const value = fresh?.[name];
              if (value !== undefined) {
                headers[name] = seal(o.keys, { purpose: 'hdr', workspaceId: id, label: `${s.alias}|${name}` }, value);
              } else if (old?.headers[name] !== undefined) {
                headers[name] = old.headers[name]!;
              }
            }
            return { alias: s.alias, url: s.url, headers };
          }),
        resources: (raw.resources ?? {}) as StoredConfig['resources'],
        ...(prev.approvals === undefined ? {} : { approvals: prev.approvals }),
      };
      await data.config.save(next);
    },
    exclusive: (fn) => withMutex(`hosted:${id}:config`, fn),
  };

  const lockPort: LockPort = {
    async read(): Promise<LockFile> {
      const text = await data.lock.read();
      return text === undefined ? { version: 1, servers: {} } : parseLock(text);
    },
    write: (_lockfile, lock) => data.lock.write(serializeLock(lock)),
    exclusive: (fn) => withMutex(`hosted:${id}:lock`, fn),
  };

  async function rootText(): Promise<string> {
    const rec = await o.store.find(id);
    if (rec === undefined) throw new ConsoleError('not_found', 404);
    return open(o.keys, { purpose: 'rootkey', workspaceId: id }, rec.sealedRootKey);
  }

  const keyPort: KeyPort = {
    privateKey: async () => rootKeyFromText(o.authority.biscuit, await rootText()).privateKey,
    publicKey: async () => rootKeyFromText(o.authority.biscuit, await rootText()).publicKey,
  };

  const registryPort: RegistryPort = {
    async readRegistry() {
      const rows = await data.registry.list();
      const items = rows.map((r) => ({
        id: r.id,
        label: r.label,
        createdAt: new Date(r.createdAtMs).toISOString(),
        expiresAt: new Date(r.expiresAtMs).toISOString(),
        tools: r.tools,
        prefixes: r.prefixes,
        rules: r.rules,
        ...(r.parentId === undefined ? {} : { parentId: r.parentId }),
        revocationIds: r.revocationIds,
        budgets: r.budgets ?? [],
        tokenKept: false,
      }));
      return JSON.stringify({ version: 1, items });
    },
    async writeRegistry(text) {
      const parsed = JSON.parse(text) as { items: Array<Record<string, unknown>> };
      const known = new Set((await data.registry.list()).map((r) => r.id));
      for (const it of parsed.items) {
        if (known.has(it['id'] as string)) continue;
        const row: RegistryRow = {
          id: it['id'] as string,
          label: it['label'] as string,
          createdAtMs: Date.parse(it['createdAt'] as string),
          expiresAtMs: Date.parse(it['expiresAt'] as string),
          tools: it['tools'] as string[],
          prefixes: it['prefixes'] as string[],
          rules: it['rules'] as RegistryRow['rules'],
          revocationIds: it['revocationIds'] as string[],
          budgets: it['budgets'] as NonNullable<RegistryRow['budgets']>,
          ...(typeof it['parentId'] === 'string' ? { parentId: it['parentId'] } : {}),
        };
        await data.registry.put(row);
      }
    },
    // Hosted mode never keeps token text (assumption A7).
    readTokens: () => Promise.resolve(undefined),
    writeTokens: () => Promise.reject(new Error('hosted mode keeps no token text')),
  };

  // ---- connector: demo, then sealed headers opened in memory for the one connection ---------------------

  const connector: UpstreamConnector = async (server, baseDir) => {
    if (server.transport !== 'http') throw new PolicyError('scheme_denied', 'hosted mode does not run stdio upstreams');
    if (demo !== undefined && server.url === DEMO_SERVER_URL) {
      const rec = await o.store.find(id);
      return demo.connect(rec?.demoChanged === true);
    }
    const mine = (await stored()).servers.find((s) => s.alias === server.alias);
    const headers: Record<string, string> = {};
    for (const [name, sealed] of Object.entries(mine?.headers ?? {})) {
      headers[name] = open(o.keys, { purpose: 'hdr', workspaceId: id, label: `${server.alias}|${name}` }, sealed);
    }
    return baseConnector({ alias: server.alias, transport: 'http', url: server.url, headers }, baseDir);
  };

  // ---- shared modules ----------------------------------------------------------------------------------

  const servers = createServers({ configPath: path.join(BASE_DIR, 'config.json'), config: configPort, lock: lockPort, policy, connector, now });
  const tools = createToolsModule({
    loadConfig: async () => parseConfig(await configPort.read(), BASE_DIR),
    connector,
    lock: lockPort,
    now,
  });
  const invitations = createInvitationService({
    authority: o.authority,
    key: keyPort,
    registry: registryPort,
    revocationStore: data.revocations,
    now,
  });
  const readUsage = createUsageReader({ budgets: () => invitations.budgets(), store: data.usage });

  // ---- helpers -----------------------------------------------------------------------------------------

  const real = (alias: string): void => {
    if (alias === SENTINEL_ALIAS) throw new ConsoleError('not_found', 404);
  };

  /** Resolves the host once and refuses a reserved answer. The response never names an address. */
  async function vet(rawUrl: string): Promise<void> {
    let url: URL;
    try {
      url = hostedPolicy.parseUrl(rawUrl);
    } catch (e) {
      if (e instanceof PolicyError) throw new ConsoleError('policy_denied', 403);
      throw new ConsoleError('invalid_input', 400);
    }
    const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
    let addrs: readonly string[];
    try {
      addrs = await resolver(host);
    } catch {
      throw new ConsoleError('upstream_unreachable', 502);
    }
    if (addrs.length === 0) throw new ConsoleError('upstream_unreachable', 502);
    if (addrs.some((a) => !classify(a).allowed)) throw new ConsoleError('policy_denied', 403);
  }

  async function addServer(input: AddHttpServer): Promise<ServerView> {
    return withMutex(`hosted:${id}:add`, async () => {
      if (input.alias === SENTINEL_ALIAS) throw new ConsoleError('conflict', 409);
      const headers = validateHeaders(input.headers);
      if ((await stored()).servers.length >= quotas.servers) throw tooMany();
      const isDemo = (() => {
        try {
          return isDemoUrl(new URL(input.url));
        } catch {
          return false;
        }
      })();
      if (!isDemo) await vet(input.url);
      pendingHeaders.set(input.alias, headers);
      try {
        const swapped = Object.fromEntries(Object.keys(headers).map((n) => [n, HEADER_PLACEHOLDER]));
        const view = await servers.addHttpServer({ alias: input.alias, url: input.url, ...(Object.keys(swapped).length === 0 ? {} : { headers: swapped }) });
        changed();
        return view;
      } finally {
        pendingHeaders.delete(input.alias);
      }
    });
  }

  const live: LiveSource = {
    configure: () => Promise.resolve({ status: 'connected' }),
    disconnect: () => Promise.resolve({ status: 'connected' }),
    status: () => Promise.resolve({ status: 'connected' }),
    subscribe(fn: (e: LiveEvent) => void) {
      const unsub = o.events?.subscribe((e) => {
        const ev = toLiveEvent(e);
        if (ev !== undefined) fn(ev);
      });
      return Promise.resolve(unsub ?? (() => undefined));
    },
  };

  async function checkInvitationQuota(): Promise<void> {
    if ((await data.registry.list()).length >= quotas.invitations) throw tooMany();
  }

  function checkSession(session: string | undefined, expected: string): void {
    if (session !== undefined && session !== expected) throw new ConsoleError('session_invalid', 400);
  }

  const sessionOf = async (): Promise<string> => {
    const rec = await o.store.find(id);
    if (rec === undefined) throw new ConsoleError('not_found', 404);
    return rec.session;
  };

  return {
    async info(): Promise<WorkspaceInfo> {
      const rec = await o.store.find(id);
      if (rec === undefined) throw new ConsoleError('not_found', 404);
      const hasDemoServer = (await stored()).servers.some((s) => s.url === DEMO_SERVER_URL);
      return {
        id,
        kind: 'hosted',
        label: 'Hosted workspace',
        authority: rec.rootPublic,
        hosted: {
          gatewayUrl: `${baseUrl}/mcp/${id}`,
          ephemeral: o.ephemeral,
          session: rec.session,
          demo: { available: demo !== undefined, present: hasDemoServer, changed: rec.demoChanged },
          quotas,
        },
      };
    },

    async listServers() {
      if ((await stored()).servers.length === 0) return [];
      return servers.listServers();
    },
    async refreshServer(alias) {
      real(alias);
      return servers.refreshServer(alias);
    },
    addHttpServer: addServer,
    async removeServer(alias) {
      real(alias);
      const current = await stored();
      if (current.servers.length === 1 && current.servers[0]!.alias === alias) {
        // parseConfig refuses a config with no server, so the last removal is made on the store directly.
        await configPort.exclusive(() => data.config.save({ ...current, servers: [], resources: {} }));
      } else {
        await servers.removeServer(alias);
      }
      changed();
    },
    proposeStdioServer: () => Promise.reject(new ConsoleError('policy_denied', 403)),
    confirmStdioServer: () => Promise.reject(new ConsoleError('policy_denied', 403)),

    async listTools(alias): Promise<ToolView[]> {
      real(alias);
      return tools.listTools(alias);
    },
    async listResourceMappings(alias): Promise<ResourceMapping[]> {
      real(alias);
      return servers.listResourceMappings(alias);
    },
    async setResourceMapping(alias, tool, arg) {
      real(alias);
      const out = await servers.setResourceMapping(alias, tool, arg);
      changed();
      return out;
    },
    async removeResourceMapping(alias, tool) {
      real(alias);
      await servers.removeResourceMapping(alias, tool);
      changed();
    },
    async approveIdentity(alias, expectedId) {
      real(alias);
      await tools.approveIdentity(alias, expectedId);
      changed();
    },
    async approveTool(alias, tool, expectedFingerprint, acceptRisk) {
      real(alias);
      const lock = await lockPort.read('');
      let approved = 0;
      for (const s of Object.values(lock.servers)) for (const t of Object.values(s.tools)) if (t.state === 'approved') approved++;
      if (approved >= quotas.tools && lock.servers[alias]?.tools[tool]?.state !== 'approved') throw tooMany();
      const view = await tools.approveTool(alias, tool, expectedFingerprint, acceptRisk);
      changed();
      return view;
    },

    listInvitations: (): Promise<InvitationView[]> => invitations.list(),
    async createInvitation(input: CreateInvitation): Promise<CreatedInvitation> {
      return withMutex(`hosted:${id}:inv`, async () => {
        checkSession(input.session, await sessionOf());
        await checkInvitationQuota();
        const { keepToken: _drop, ...rest } = input;
        return invitations.create(rest);
      });
    },
    async narrowInvitation(input: NarrowInvitation): Promise<CreatedInvitation> {
      return withMutex(`hosted:${id}:inv`, async () => {
        checkSession(input.session, await sessionOf());
        await checkInvitationQuota();
        const { keepToken: _drop, ...rest } = input;
        return invitations.narrow(rest);
      });
    },
    revokeInvitation: (invitationId) => invitations.revoke(invitationId),

    async connectEntries(): Promise<ConnectEntries> {
      return {
        http: {
          name: ENTRY_NAME,
          json: JSON.stringify({ url: `${baseUrl}/mcp/${id}`, headers: { Authorization: `Bearer ${INVITATION_PLACEHOLDER}` } }, null, 2),
        },
      };
    },

    async auditHistory(q: AuditQuery): Promise<AuditRow[]> {
      const limit = Math.max(1, Math.min(AUDIT_MAX_LIMIT, Math.floor(q.limit ?? AUDIT_DEFAULT_LIMIT)));
      const lines = await data.audit.recent(AUDIT_MAX_LIMIT);
      const rows: AuditRow[] = [];
      for (let i = lines.length - 1; i >= 0 && rows.length < limit; i--) {
        const row = auditRowFromLine(lines[i]!);
        if (row === undefined) continue;
        if (q.kind !== undefined && row.kind !== q.kind) continue;
        if (q.tool !== undefined && row.tool !== q.tool) continue;
        if (q.server !== undefined && row.alias !== q.server) continue;
        rows.push(row);
      }
      return rows;
    },
    live,
    usage: (): Promise<UsageRow[]> => readUsage(),
    approvals: o.approvals ?? createEmptyApprovalsPort(),
    async listWebhooks(): Promise<WebhookView[]> {
      return (await data.webhooks.list()).map(webhookView);
    },
    createWebhook(input: CreateWebhook): Promise<CreatedWebhook> {
      return withMutex(`hosted:${id}:webhooks`, async () => {
        if (
          typeof input.url !== 'string' ||
          input.url === '' ||
          input.url.includes('\0') ||
          !(WEBHOOK_FORMATS as readonly string[]).includes(input.format) ||
          !Array.isArray(input.subscribedTypes) ||
          input.subscribedTypes.some((t) => !(WEBHOOK_EVENT_TYPES as readonly string[]).includes(t))
        ) {
          throw new ConsoleError('invalid_input', 400);
        }
        if ((await data.webhooks.count()) >= data.webhooks.limit) throw tooMany();
        // The URL is checked before any secret exists, so a rejected URL stores nothing.
        await vet(input.url);
        const webhookId = randomBytes(16).toString('hex');
        const secret = `whsec_${randomBytes(32).toString('base64url')}`;
        const def: WebhookDefinition = {
          id: webhookId,
          url: input.url,
          format: input.format,
          subscribedTypes: [...new Set(input.subscribedTypes)],
          secretSealed: seal(o.keys, { purpose: 'webhook', workspaceId: id, label: webhookId }, secret),
          createdAtMs: now().getTime(),
        };
        try {
          await data.webhooks.put(def);
        } catch (e) {
          if (e instanceof WebhookQuotaError) throw tooMany();
          throw e;
        }
        changed();
        return { webhook: webhookView(def), secret };
      });
    },
    removeWebhook(webhookId: string): Promise<void> {
      return withMutex(`hosted:${id}:webhooks`, async () => {
        if (!(await data.webhooks.list()).some((w) => w.id === webhookId)) throw new ConsoleError('not_found', 404);
        await data.webhooks.remove(webhookId);
        changed();
      });
    },

    addDemoServer(alias = DEMO_DEFAULT_ALIAS) {
      if (demo === undefined) return Promise.reject(new ConsoleError('policy_denied', 403));
      return addServer({ alias, url: DEMO_SERVER_URL });
    },
    async setDemoChanged(value) {
      await data.setDemoChanged(value);
      changed();
    },
  };
}

export interface NewHostedWorkspace {
  id: string;
  /** The full workspace key. Shown to the user once; the store keeps only its keyed hash. */
  key: string;
}

/**
 * Creates a workspace: new Biscuit root key sealed under the master key (purpose `rootkey`, bound to the
 * workspace id), the workspace key hashed, and a random session. Returns `undefined` when the cap is reached.
 */
export async function createHostedWorkspace(o: {
  store: WorkspaceStore;
  keys: Subkeys;
  authority: Authority;
  cap: number;
  now?: () => Date;
}): Promise<NewHostedWorkspace | undefined> {
  const wk = newWorkspaceKey();
  const root = generateRootKey(o.authority.biscuit);
  const status = await o.store.create(
    {
      id: wk.id,
      keyHash: hashWorkspaceKey(o.keys, wk.secret),
      sealedRootKey: seal(o.keys, { purpose: 'rootkey', workspaceId: wk.id }, root.privateKey.toString()),
      rootPublic: root.publicKey.toString(),
      session: randomBytes(16).toString('hex'),
      createdAtMs: (o.now ?? (() => new Date()))().getTime(),
    },
    o.cap,
  );
  return status === 'ok' ? { id: wk.id, key: wk.key } : undefined;
}
