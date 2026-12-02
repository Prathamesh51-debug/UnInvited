// LocalBackend: wires the console modules to one gateway config on this machine. Nothing here
// holds logic of its own; each method calls the module that owns the behavior.
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createAuthority, defaultKeyDir, loadOrCreateRootKey } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import { loadConfig } from '../../config.js';
import { createFileRevocationStore } from '../../revocation-store.js';
import { createDefaultConnector } from '../../upstream.js';
import type { UpstreamConnector } from '../../upstream.js';
import { defaultUpstreamPolicy } from '../../upstream-policy.js';
import type { UpstreamPolicy } from '../../upstream-policy.js';
import { createFileUsageStore } from '../../usage-store.js';
import type { ConsoleBackend } from '../backend.js';
import { ConsoleError } from '../types.js';
import type { LiveSource } from '../types.js';
import { createLocalApprovalsPort } from './approvals.js';
import { auditHistory } from './audit.js';
import { connectEntries } from './connect.js';
import { createInvitationService } from './invitations.js';
import { createLiveSource } from './live.js';
import { createServers } from './servers.js';
import { createToolsModule } from './tools.js';
import { createUsageReader } from './usage.js';
import { createLocalWebhooksPort } from './webhooks.js';

export interface LocalBackendOptions {
  /** Gateway config file the console edits and reads. */
  configPath: string;
  /** Root key directory. Default: `~/.uninvited`. */
  keyDir?: string;
  /** Directory for `invitations.json` and `tokens.json`. Default: `<config dir>/.uninvited/console`. */
  registryDir?: string;
  /** Absolute path of `bin/uninvited.mjs`, for the stdio connect entry. Default: this package's bin. */
  binPath?: string;
  /** URL of a running `serve --http` gateway's /mcp, for the http connect entry. */
  httpUrl?: string;
  connector?: UpstreamConnector;
  policy?: UpstreamPolicy;
  authority?: Authority;
  now?: () => Date;
  fetch?: typeof fetch;
  /** Reconnect delay for the live source (tests use a short one). */
  backoffMs?: (attempt: number) => number;
}

const EVENTS_TOOL = 'uninvited__events';
const EVENTS_RESOURCE = '/events/';
const EVENTS_TOKEN_LIFETIME_MS = 60 * 60 * 1000;

export async function createLocalBackend(o: LocalBackendOptions): Promise<ConsoleBackend> {
  const configPath = path.resolve(o.configPath);
  const baseDir = path.dirname(configPath);
  const now = o.now ?? (() => new Date());
  const keyDir = o.keyDir === undefined ? defaultKeyDir() : path.resolve(o.keyDir);
  const registryDir = o.registryDir === undefined ? path.join(baseDir, '.uninvited', 'console') : path.resolve(o.registryDir);
  const policy = o.policy ?? defaultUpstreamPolicy();
  const connector = o.connector ?? createDefaultConnector({ policy });
  const authority = o.authority ?? (await createAuthority({ now }));

  // The stores must be the ones a gateway started from this config uses, so a revoke or a budget
  // count made here is the one the gateway sees. Their directories are fixed by the config file.
  const config = await loadConfig(configPath);
  const revocationStore = createFileRevocationStore(config.revocationDir ?? path.resolve('.uninvited'));
  const usageStore = createFileUsageStore(config.usageDir ?? path.resolve('.uninvited/usage'));

  const servers = createServers({ configPath, policy, connector, now });
  const tools = createToolsModule({ loadConfig: () => loadConfig(configPath), connector, now });
  const invitations = createInvitationService({ authority, keyDir, registryDir, revocationStore, now });
  const webhooks = createLocalWebhooksPort({ policy, baseDir });
  const readUsage = createUsageReader({ budgets: () => invitations.budgets(), store: usageStore });

  async function rootKey() {
    try {
      return await loadOrCreateRootKey(authority.biscuit, keyDir);
    } catch {
      throw new ConsoleError('key_unavailable', 500);
    }
  }

  // The events invitation is minted synchronously inside the live source, so the root key is
  // loaded here first. It stays in this closure and is never returned.
  let eventsKey: Awaited<ReturnType<typeof rootKey>>['privateKey'] | undefined;
  const inner = createLiveSource({
    policy,
    mintToken: (session) => {
      if (eventsKey === undefined) throw new Error('events key not loaded');
      return authority.serialize(
        authority.invite(eventsKey, {
          tools: [EVENTS_TOOL],
          resourcePrefixes: [EVENTS_RESOURCE],
          expiresAt: new Date(now().getTime() + EVENTS_TOKEN_LIFETIME_MS),
          ...(session === undefined ? {} : { session }),
        }),
      );
    },
    ...(o.fetch === undefined ? {} : { fetch: o.fetch }),
    ...(o.backoffMs === undefined ? {} : { backoffMs: o.backoffMs }),
  });
  const live: LiveSource = {
    async configure(url, session) {
      eventsKey ??= (await rootKey()).privateKey;
      return inner.configure(url, session);
    },
    disconnect: () => inner.disconnect(),
    status: () => inner.status(),
    subscribe: (fn) => inner.subscribe(fn),
  };

  const binPath = o.binPath ?? fileURLToPath(new URL('../../../bin/uninvited.mjs', import.meta.url));

  return {
    async info() {
      const { publicKey } = await rootKey();
      return { id: 'local', kind: 'local', label: path.basename(configPath), authority: publicKey.toString() };
    },
    listServers: () => servers.listServers(),
    refreshServer: (alias) => servers.refreshServer(alias),
    addHttpServer: (input) => servers.addHttpServer(input),
    removeServer: (alias) => servers.removeServer(alias),
    proposeStdioServer: (input) => servers.proposeStdioServer(input),
    confirmStdioServer: (proposalId, commandLine) => servers.confirmStdioServer(proposalId, commandLine),
    listTools: (alias) => tools.listTools(alias),
    listResourceMappings: (alias) => servers.listResourceMappings(alias),
    setResourceMapping: (alias, tool, arg) => servers.setResourceMapping(alias, tool, arg),
    removeResourceMapping: (alias, tool) => servers.removeResourceMapping(alias, tool),
    approveIdentity: (alias, expectedId) => tools.approveIdentity(alias, expectedId),
    approveTool: (alias, tool, expectedFingerprint, acceptRisk) => tools.approveTool(alias, tool, expectedFingerprint, acceptRisk),
    listInvitations: () => invitations.list(),
    createInvitation: (input) => invitations.create(input),
    narrowInvitation: (input) => invitations.narrow(input),
    revokeInvitation: (id) => invitations.revoke(id),
    async connectEntries() {
      return connectEntries({ binPath, configPath, ...(o.httpUrl === undefined ? {} : { httpUrl: o.httpUrl }) });
    },
    auditHistory: (q) => auditHistory(config.auditLog, q),
    live,
    usage: () => readUsage(),
    approvals: createLocalApprovalsPort({
      configPath,
      approvalDir: config.approvalDir ?? path.resolve('.uninvited/approvals'),
      auditLog: config.auditLog,
      now: () => now().getTime(),
    }),
    listWebhooks: () => webhooks.list(),
    createWebhook: (input) => webhooks.create(input),
    removeWebhook: (id) => webhooks.remove(id),
  };
}
