import { randomBytes } from 'node:crypto';
import { open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { ConfigError, parseConfig } from '../../config.js';
import type { GatewayConfig, HttpServerConfig, StdioServerConfig } from '../../config.js';
import { readLock } from '../../lockfile.js';
import { evaluateIdentity } from '../../pins.js';
import { defaultConnector, listAllTools, resolveIdentity } from '../../upstream.js';
import type { UpstreamConnector } from '../../upstream.js';
import { defaultUpstreamPolicy } from '../../upstream-policy.js';
import type { UpstreamPolicy } from '../../upstream-policy.js';
import { ConsoleError } from '../types.js';
import type { AddHttpServer, ResourceMapping, ServerStatus, ServerView, StdioInput, StdioProposal } from '../types.js';

export interface ServersDeps {
  /** Config file the console edits. */
  configPath: string;
  policy?: UpstreamPolicy;
  connector?: UpstreamConnector;
  now?: () => Date;
  /** Test hook: replaces `fs.rename` for the atomic write. */
  rename?: (from: string, to: string) => Promise<void>;
}

export interface ServersModule {
  listServers(): Promise<ServerView[]>;
  refreshServer(alias: string): Promise<ServerView>;
  addHttpServer(input: AddHttpServer): Promise<ServerView>;
  removeServer(alias: string): Promise<void>;
  proposeStdioServer(input: StdioInput): Promise<StdioProposal>;
  confirmStdioServer(proposalId: string, commandLine: string): Promise<ServerView>;
  listResourceMappings(alias: string): Promise<ResourceMapping[]>;
  setResourceMapping(alias: string, tool: string, arg: string): Promise<ResourceMapping>;
  removeResourceMapping(alias: string, tool: string): Promise<void>;
}

const ENV_REF = /^env:[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/;
const MAX_HEADERS = 20;
const PROPOSAL_TTL_MS = 10 * 60 * 1000;
const MAX_PROPOSALS = 20;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** One queue per config file, shared by every module instance in this process. */
const queues = new Map<string, Promise<unknown>>();

function withMutex<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return run;
}

/** Writes `text` to a temp file next to `file`, syncs it, and renames it over `file`. */
export async function writeTextAtomic(file: string, text: string, doRename: (a: string, b: string) => Promise<void> = rename): Promise<void> {
  const tmp = path.join(path.dirname(file), `${path.basename(file)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    const fh = await open(tmp, 'w');
    try {
      await fh.writeFile(text, 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    for (let attempt = 0; ; attempt++) {
      try {
        await doRename(tmp, file);
        return;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (attempt < 3 && (code === 'EPERM' || code === 'EBUSY')) {
          await sleep(50);
          continue;
        }
        throw e;
      }
    }
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw e;
  }
}

type RawConfig = Record<string, unknown> & { servers?: unknown; resources?: unknown };

// Same patterns as the config schema's `toolName` and `resourceArg`.
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const ARG_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

function rawMap(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function quoteArg(a: string): string {
  return /[\s"'\\]/.test(a) || a === '' ? JSON.stringify(a) : a;
}

function commandLineOf(command: string, args: readonly string[]): string {
  return [command, ...args].map(quoteArg).join(' ');
}

function isNpx(command: string): boolean {
  return command === 'npx' || command === 'npx.cmd';
}

/** Display form of a URL without userinfo or query. */
function displayUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return '(invalid url)';
  }
}

interface Proposal {
  server: StdioServerConfig;
  commandLine: string;
  createdAt: number;
}

export function createServers(deps: ServersDeps): ServersModule {
  const configPath = path.resolve(deps.configPath);
  const baseDir = path.dirname(configPath);
  const policy = deps.policy ?? defaultUpstreamPolicy();
  const connector = deps.connector ?? defaultConnector;
  const now = deps.now ?? (() => new Date());
  const proposals = new Map<string, Proposal>();
  /** Last explicit refresh result per stdio alias. Only a failed refresh changes the status. */
  const refreshFailed = new Set<string>();

  async function readRaw(): Promise<{ raw: RawConfig; config: GatewayConfig }> {
    let text: string;
    try {
      text = await readFile(configPath, 'utf8');
    } catch {
      throw new ConsoleError('config_invalid', 500);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('shape');
    } catch {
      throw new ConsoleError('config_invalid', 500);
    }
    try {
      return { raw: raw as RawConfig, config: parseConfig(text, baseDir) };
    } catch (e) {
      if (e instanceof ConfigError) throw new ConsoleError('config_invalid', 500);
      throw e;
    }
  }

  async function readConfig(): Promise<GatewayConfig> {
    return (await readRaw()).config;
  }

  /** Validates the candidate with parseConfig, then writes it atomically. Throws before any write. */
  async function commit(raw: RawConfig): Promise<GatewayConfig> {
    const text = JSON.stringify(raw, null, 2) + '\n';
    let config: GatewayConfig;
    try {
      config = parseConfig(text, baseDir);
    } catch (e) {
      if (e instanceof ConfigError) throw new ConsoleError('invalid_input', 400);
      throw e;
    }
    await writeTextAtomic(configPath, text, deps.rename);
    return config;
  }

  function rawServers(raw: RawConfig): Array<Record<string, unknown>> {
    return Array.isArray(raw.servers) ? (raw.servers as Array<Record<string, unknown>>) : [];
  }

  interface StatusInfo {
    status: ServerStatus;
    identityId?: string;
    pinnedIdentityId?: string;
  }

  async function statusOf(config: GatewayConfig, server: HttpServerConfig | StdioServerConfig): Promise<StatusInfo> {
    if (server.transport === 'http') {
      try {
        policy.checkUrl(new URL(server.url));
      } catch {
        return { status: 'policy_denied' };
      }
    } else if (refreshFailed.has(server.alias)) {
      return { status: 'unreachable' };
    }
    // For stdio, resolveIdentity only hashes files or computes the npx identity; it starts nothing.
    const id = await resolveIdentity(server, config.baseDir, connector);
    if (!id.ok) return { status: 'unreachable' };
    let pin;
    try {
      pin = (await readLock(config.lockfile)).servers[server.alias]?.identity;
    } catch {
      return { status: 'identity_changed', identityId: id.id };
    }
    const changed = evaluateIdentity(pin, id.id).state === 'quarantined';
    const info: StatusInfo = { status: changed ? 'identity_changed' : 'connected', identityId: id.id };
    if (pin?.id !== undefined && pin.id !== id.id) info.pinnedIdentityId = pin.id;
    return info;
  }

  async function viewOf(config: GatewayConfig, server: HttpServerConfig | StdioServerConfig): Promise<ServerView> {
    const { status, identityId, pinnedIdentityId } = await statusOf(config, server);
    const ids = {
      ...(identityId === undefined ? {} : { identityId }),
      ...(pinnedIdentityId === undefined ? {} : { pinnedIdentityId }),
    };
    if (server.transport === 'http') {
      return { alias: server.alias, transport: 'http', target: displayUrl(server.url), headerNames: Object.keys(server.headers ?? {}), status, ...ids };
    }
    return { alias: server.alias, transport: 'stdio', target: commandLineOf(server.command, server.args), headerNames: [], status, ...ids };
  }
  function validateHeaders(headers: Record<string, string> | undefined): Record<string, string> | undefined {
    if (headers === undefined) return undefined;
    const entries = Object.entries(headers);
    if (entries.length > MAX_HEADERS) throw new ConsoleError('header_not_env', 400);
    for (const [name, value] of entries) {
      if (!HEADER_NAME.test(name) || typeof value !== 'string' || !ENV_REF.test(value)) throw new ConsoleError('header_not_env', 400);
    }
    return entries.length === 0 ? undefined : Object.fromEntries(entries);
  }

  async function appendServer(entry: Record<string, unknown>): Promise<GatewayConfig> {
    return withMutex(configPath, async () => {
      const { raw } = await readRaw();
      const servers = rawServers(raw);
      if (servers.some((s) => s.alias === entry.alias)) throw new ConsoleError('conflict', 409);
      return commit({ ...raw, servers: [...servers, entry] });
    });
  }

  return {
    async listServers() {
      const config = await readConfig();
      return Promise.all(config.servers.map((s) => viewOf(config, s)));
    },

    async refreshServer(alias) {
      const config = await readConfig();
      const server = config.servers.find((s) => s.alias === alias);
      if (server === undefined) throw new ConsoleError('not_found', 404);
      if (server.transport === 'stdio') {
        // A stdio upstream starts only with an approved identity (Requirement 5.8).
        const id = await resolveIdentity(server, config.baseDir, connector);
        let pin;
        try {
          pin = (await readLock(config.lockfile)).servers[alias]?.identity;
        } catch {
          throw new ConsoleError('identity_not_approved', 409);
        }
        if (!id.ok || evaluateIdentity(pin, id.id).state !== 'approved') throw new ConsoleError('identity_not_approved', 409);
        const client = new Client({ name: 'uninvited-console', version: '0.0.0' });
        let timer: NodeJS.Timeout | undefined;
        try {
          const work = (async () => {
            await client.connect(await connector(server, config.baseDir));
            await listAllTools(client);
          })();
          const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('timeout')), policy.responseTimeoutMs);
          });
          work.catch(() => undefined);
          await Promise.race([work, timeout]);
          refreshFailed.delete(alias);
        } catch {
          refreshFailed.add(alias);
        } finally {
          if (timer !== undefined) clearTimeout(timer);
          await client.close().catch(() => undefined);
        }
      }
      return viewOf(config, server);
    },

    async addHttpServer(input) {
      let url: URL;
      try {
        url = new URL(input.url);
      } catch {
        throw new ConsoleError('invalid_input', 400);
      }
      try {
        policy.checkUrl(url);
      } catch {
        throw new ConsoleError('policy_denied', 400);
      }
      const headers = validateHeaders(input.headers);
      const entry: Record<string, unknown> = { alias: input.alias, transport: 'http', url: input.url };
      if (headers !== undefined) entry.headers = headers;
      const config = await appendServer(entry);
      const added = config.servers.find((s) => s.alias === input.alias);
      if (added === undefined) throw new ConsoleError('config_invalid', 500);
      return viewOf(config, added);
    },

    async removeServer(alias) {
      await withMutex(configPath, async () => {
        const { raw } = await readRaw();
        const servers = rawServers(raw);
        if (!servers.some((s) => s.alias === alias)) throw new ConsoleError('not_found', 404);
        const next: RawConfig = { ...raw, servers: servers.filter((s) => s.alias !== alias) };
        if (typeof raw.resources === 'object' && raw.resources !== null && !Array.isArray(raw.resources)) {
          const { [alias]: _dropped, ...rest } = raw.resources as Record<string, unknown>;
          next.resources = rest;
        }
        // The lockfile entry stays so a re-added alias is still compared with its old approval.
        await commit(next);
        refreshFailed.delete(alias);
      });
    },

    async proposeStdioServer(input) {
      const args = input.args ?? [];
      const server: StdioServerConfig = { alias: input.alias, transport: 'stdio', command: input.command, args };
      if (input.cwd !== undefined) server.cwd = input.cwd;
      // parseConfig needs identityDir or an npx command; a local command is identified by its working directory.
      if (!isNpx(input.command) && input.cwd !== undefined) server.identityDir = input.cwd;
      // Dry run of the exact validation the confirm step will do. Nothing is written or started.
      const { raw } = await readRaw();
      const servers = rawServers(raw);
      if (servers.some((s) => s.alias === server.alias)) throw new ConsoleError('conflict', 409);
      try {
        parseConfig(JSON.stringify({ ...raw, servers: [...servers, server] }), baseDir);
      } catch (e) {
        if (e instanceof ConfigError) throw new ConsoleError('invalid_input', 400);
        throw e;
      }
      const t = now().getTime();
      for (const [id, p] of proposals) if (t - p.createdAt > PROPOSAL_TTL_MS) proposals.delete(id);
      while (proposals.size >= MAX_PROPOSALS) {
        const oldest = proposals.keys().next().value;
        if (oldest === undefined) break;
        proposals.delete(oldest);
      }
      const proposalId = randomBytes(16).toString('hex');
      const commandLine = commandLineOf(server.command, server.args);
      proposals.set(proposalId, { server, commandLine, createdAt: t });
      return { proposalId, commandLine, cwd: path.resolve(baseDir, server.cwd ?? '.') };
    },

    async confirmStdioServer(proposalId, commandLine) {
      const p = proposals.get(proposalId);
      if (p === undefined || now().getTime() - p.createdAt > PROPOSAL_TTL_MS) {
        proposals.delete(proposalId);
        throw new ConsoleError('not_found', 404);
      }
      if (commandLine !== p.commandLine) throw new ConsoleError('invalid_input', 400);
      const config = await appendServer({ ...p.server });
      proposals.delete(proposalId);
      const added = config.servers.find((s) => s.alias === p.server.alias);
      if (added === undefined) throw new ConsoleError('config_invalid', 500);
      return viewOf(config, added);
    },

    async listResourceMappings(alias) {
      const config = await readConfig();
      if (!config.servers.some((s) => s.alias === alias)) throw new ConsoleError('not_found', 404);
      const own = Object.hasOwn(config.resources, alias) ? (config.resources[alias] ?? {}) : {};
      return Object.entries(own)
        .map(([tool, m]) => ({ alias, tool, arg: m.arg }))
        .sort((a, b) => (a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0));
    },

    async setResourceMapping(alias, tool, arg) {
      if (!TOOL_NAME.test(tool) || !ARG_NAME.test(arg)) throw new ConsoleError('invalid_input', 400);
      await withMutex(configPath, async () => {
        const { raw } = await readRaw();
        if (!rawServers(raw).some((s) => s.alias === alias)) throw new ConsoleError('not_found', 404);
        const all = rawMap(raw.resources);
        const mine = rawMap(all[alias]);
        // parseConfig inside commit is the final check; nothing is written if it refuses.
        await commit({ ...raw, resources: { ...all, [alias]: { ...mine, [tool]: { arg } } } });
      });
      return { alias, tool, arg };
    },

    async removeResourceMapping(alias, tool) {
      await withMutex(configPath, async () => {
        const { raw } = await readRaw();
        if (!rawServers(raw).some((s) => s.alias === alias)) throw new ConsoleError('not_found', 404);
        const all = rawMap(raw.resources);
        const mine = rawMap(all[alias]);
        if (!Object.hasOwn(mine, tool)) throw new ConsoleError('not_found', 404);
        const { [tool]: _gone, ...rest } = mine;
        const { [alias]: _old, ...others } = all;
        await commit({ ...raw, resources: Object.keys(rest).length === 0 ? others : { ...others, [alias]: rest } });
      });
    },
  };
}
