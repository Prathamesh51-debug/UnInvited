import { Client } from '@modelcontextprotocol/client';
import { canonicalize, fingerprintTool, scanTool } from '@uninvited/core';
import type { FieldChange, ToolDefinition } from '@uninvited/core';
import type { GatewayConfig } from '../../config.js';
import type { ToolPin } from '../../lockfile.js';
import { approveServer, evaluateIdentity, evaluateTool } from '../../pins.js';
import { listAllTools, resolveIdentity } from '../../upstream.js';
import type { UpstreamConnector, UpstreamServer } from '../../upstream.js';
import { ConsoleError } from '../types.js';
import { createFileLockPort } from './ports.js';
import type { LockPort } from './ports.js';
import type { ToolDiffEntry, ToolState, ToolView } from '../types.js';

const MAX_VALUE_CHARS = 200;

export interface ToolsDeps {
  /** Loads the current config on every call, so edits made by the servers module are seen. */
  loadConfig: () => Promise<GatewayConfig>;
  connector: UpstreamConnector;
  /** Where pins are read and written. Default: the lockfile the config names. */
  lock?: LockPort;
  now?: () => Date;
}

export interface ToolsModule {
  listTools(alias: string): Promise<ToolView[]>;
  approveIdentity(alias: string, expectedId: string): Promise<void>;
  /** Throws `risk_not_accepted` (409) for a high-severity finding unless `acceptRisk` is exactly `true`. */
  approveTool(alias: string, tool: string, expectedFingerprint: string, acceptRisk?: boolean): Promise<ToolView>;
}

function cut(value: unknown): string {
  if (value === undefined) return '(absent)';
  let text: string;
  try {
    text = canonicalize(value);
  } catch {
    text = '(unprintable)';
  }
  return text.length > MAX_VALUE_CHARS ? `${text.slice(0, MAX_VALUE_CHARS)}...` : text;
}

function toDiff(changes: readonly FieldChange[] | undefined): ToolDiffEntry[] | undefined {
  if (changes === undefined || changes.length === 0) return undefined;
  return changes.map((c) => ({ field: c.field, before: cut(c.before), after: cut(c.after) }));
}

async function fetchTools(connector: UpstreamConnector, server: UpstreamServer, baseDir: string): Promise<ToolDefinition[]> {
  const client = new Client({ name: 'uninvited-console', version: '0' });
  try {
    await client.connect(await connector(server, baseDir));
    return await listAllTools(client);
  } catch {
    throw new ConsoleError('upstream_unreachable', 502);
  } finally {
    await client.close().catch(() => undefined);
  }
}

const ARG_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** Top-level properties declared `type: "string"` whose names a resource mapping accepts. */
function stringArgsOf(schema: unknown): string[] {
  if (typeof schema !== 'object' || schema === null) return [];
  const props = (schema as { properties?: unknown }).properties;
  if (typeof props !== 'object' || props === null || Array.isArray(props)) return [];
  return Object.entries(props)
    .filter(([name, p]) => ARG_NAME.test(name) && typeof p === 'object' && p !== null && (p as { type?: unknown }).type === 'string')
    .map(([name]) => name)
    .sort();
}

function pinnedView(alias: string, name: string, pin: ToolPin): ToolView {
  const view: ToolView = {
    alias,
    name,
    fingerprint: pin.seen ?? pin.fingerprint ?? '',
    state: pin.state === 'pending' ? 'new' : 'quarantined',
  };
  if (pin.fingerprint !== undefined) view.pinned = pin.fingerprint;
  return view;
}

export function createToolsModule(deps: ToolsDeps): ToolsModule {
  const now = deps.now ?? (() => new Date());
  const lockPort = deps.lock ?? createFileLockPort();

  async function context(alias: string) {
    const config = await deps.loadConfig();
    const server = config.servers.find((s) => s.alias === alias);
    if (server === undefined) throw new ConsoleError('not_found', 404);
    const lock = await lockPort.read(config.lockfile);
    const idOut = await resolveIdentity(server, config.baseDir, deps.connector);
    if (!idOut.ok) throw new ConsoleError('upstream_unreachable', 502);
    return { config, server, lock, idOut, entry: lock.servers[alias] };
  }

  function view(alias: string, tool: ToolDefinition, pin: ToolPin | undefined, identityOk: boolean): ToolView {
    const ev = evaluateTool(identityOk, pin, tool);
    const state: ToolState =
      ev.state === 'approved' ? 'approved' : ev.state === 'pending' ? 'new' : ev.reasons.includes('tool_changed') ? 'changed' : 'quarantined';
    const out: ToolView = { alias, name: tool.name, fingerprint: fingerprintTool(tool), state };
    if (pin?.fingerprint !== undefined) out.pinned = pin.fingerprint;
    const diff = toDiff(ev.diff);
    if (diff !== undefined) out.diff = diff;
    out.stringArgs = stringArgsOf(tool.inputSchema);
    const scan = scanTool(tool);
    if (scan.highestSeverity !== undefined) out.risk = { findings: scan.findings, highestSeverity: scan.highestSeverity };
    return out;
  }

  return {
    async listTools(alias) {
      const { config, server, idOut, entry } = await context(alias);
      const idEval = evaluateIdentity(entry?.identity, idOut.id);
      if (idEval.state !== 'approved') {
        // Never start the upstream for an identity that is not approved; show what the lock holds.
        return Object.entries(entry?.tools ?? {}).map(([name, pin]) => pinnedView(alias, name, pin));
      }
      const tools = await fetchTools(deps.connector, server, config.baseDir);
      return tools.map((t) => view(alias, t, entry?.tools[t.name], true));
    },

    async approveIdentity(alias, expectedId) {
      const { config, idOut } = await context(alias);
      if (idOut.id !== expectedId) throw new ConsoleError('changed_since_viewed', 409);
      await lockPort.exclusive(async () => {
        const lock = await lockPort.read(config.lockfile);
        await lockPort.write(config.lockfile, approveServer(lock, alias, idOut.id, [], undefined, now()));
      });
    },

    async approveTool(alias, tool, expectedFingerprint, acceptRisk) {
      const { config, server, idOut, entry } = await context(alias);
      if (evaluateIdentity(entry?.identity, idOut.id).state !== 'approved') throw new ConsoleError('identity_not_approved', 409);
      const tools = await fetchTools(deps.connector, server, config.baseDir);
      const current = tools.find((t) => t.name === tool);
      if (current === undefined || fingerprintTool(current) !== expectedFingerprint) {
        throw new ConsoleError('changed_since_viewed', 409);
      }
      // Server-side gate: the UI confirm is a convenience, this check is the enforcement.
      if (scanTool(current).highestSeverity === 'high' && acceptRisk !== true) throw new ConsoleError('risk_not_accepted', 409);
      return lockPort.exclusive(async () => {
        const lock = await lockPort.read(config.lockfile);
        const next = approveServer(lock, alias, idOut.id, tools, tool, now());
        const approved = next.servers[alias]?.tools[tool];
        if (approved?.fingerprint !== expectedFingerprint) throw new ConsoleError('changed_since_viewed', 409);
        await lockPort.write(config.lockfile, next);
        return view(alias, current, approved, true);
      });
    },
  };
}
