import { Client } from '@modelcontextprotocol/client';
import { diffTools, fingerprintTool } from '@uninvited/gateway/hosted';
import type {
  TrackerChangedTool,
  TrackerHistoryStore,
  TrackerSnapshotEntry,
  ToolDefinition,
} from '@uninvited/gateway/hosted';
import { listAllTools, PolicyError } from '@uninvited/gateway';
import type { UpstreamConnector } from '@uninvited/gateway';
import type { TrackerServerConfig } from './config.js';

export const DEFAULT_POLL_TIMEOUT_MS = 30_000;

export type PollOutcome = 'change' | 'unchanged' | 'unreachable' | 'store_error';

export interface PollResult {
  alias: string;
  outcome: PollOutcome;
}

export interface PollOptions {
  now?: () => number;
  /** Bound on one server's connect plus list. */
  timeoutMs?: number;
  /**
   * Tool definitions seen at the last stored snapshot, by alias. The store keeps only fingerprints, so
   * field-level diffs for a changed tool need the previous definition from here. After a restart the
   * cache is empty and such a tool is reported as changed with an empty field list.
   */
  toolCache?: Map<string, Map<string, ToolDefinition>>;
}

const defaultCaches = new WeakMap<TrackerHistoryStore, Map<string, Map<string, ToolDefinition>>>();
const inFlight = new WeakSet<TrackerHistoryStore>();

const byName = (a: { name: string }, b: { name: string }): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** Never raw error text: a policy reason code, or a fixed string. */
function reasonOf(e: unknown): string {
  return e instanceof PolicyError ? e.reason : 'upstream_unavailable';
}

async function listServerTools(server: TrackerServerConfig, connector: UpstreamConnector, timeoutMs: number): Promise<ToolDefinition[]> {
  const client = new Client({ name: 'uninvited-tracker', version: '0.0.0' });
  let timer: NodeJS.Timeout | undefined;
  let timedOut = false;
  try {
    const work = (async () => {
      const transport = await connector({ alias: server.alias, transport: 'http', url: server.url }, '.');
      if (timedOut) {
        await transport.close();
        throw new Error('timeout');
      }
      await client.connect(transport);
      if (timedOut) {
        await client.close();
        throw new Error('timeout');
      }
      return listAllTools(client);
    })();
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new Error('timeout'));
      }, timeoutMs);
    });
    return await Promise.race([work, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    const closing = client.close().catch(() => undefined);
    if (!timedOut) await closing;
  }
}

export interface FieldDiffResult {
  toolsAdded: string[];
  toolsRemoved: string[];
  toolsChanged: TrackerChangedTool[];
}

/**
 * Compares the new snapshot with the last stored one. `changed` means the same name with another
 * fingerprint; its field diff comes from `diffTools` when the previous definition is known and still
 * matches the stored fingerprint, otherwise it is empty.
 */
export function computeFieldDiffs(
  last: readonly TrackerSnapshotEntry[] | undefined,
  tools: readonly ToolDefinition[],
  previousTools: ReadonlyMap<string, ToolDefinition> = new Map(),
): FieldDiffResult {
  const before = new Map((last ?? []).map((e) => [e.name, e.fingerprint]));
  const after = new Map(tools.map((t) => [t.name, t]));
  const toolsAdded: string[] = [];
  const toolsChanged: TrackerChangedTool[] = [];
  for (const [name, tool] of after) {
    const old = before.get(name);
    if (old === undefined) toolsAdded.push(name);
    else if (old !== fingerprintTool(tool)) {
      const prev = previousTools.get(name);
      toolsChanged.push({ name, diff: prev !== undefined && fingerprintTool(prev) === old ? diffTools(prev, tool) : [] });
    }
  }
  const toolsRemoved = [...before.keys()].filter((n) => !after.has(n));
  toolsAdded.sort();
  toolsRemoved.sort();
  toolsChanged.sort(byName);
  return { toolsAdded, toolsRemoved, toolsChanged };
}

const sameSnapshot = (a: readonly TrackerSnapshotEntry[], b: readonly TrackerSnapshotEntry[]): boolean =>
  a.length === b.length && a.every((e, i) => e.name === b[i]?.name && e.fingerprint === b[i]?.fingerprint);

async function pollServer(
  server: TrackerServerConfig,
  store: TrackerHistoryStore,
  connector: UpstreamConnector,
  o: Required<Pick<PollOptions, 'now' | 'timeoutMs'>>,
  cache: Map<string, Map<string, ToolDefinition>>,
): Promise<PollOutcome> {
  let tools: ToolDefinition[];
  try {
    tools = await listServerTools(server, connector, o.timeoutMs);
  } catch (e) {
    try {
      await store.appendHistory(server.alias, { atMs: o.now(), kind: 'unreachable', detail: reasonOf(e) });
      return 'unreachable';
    } catch {
      return 'store_error';
    }
  }
  try {
    const snapshot: TrackerSnapshotEntry[] = tools
      .map((t) => ({ name: t.name, fingerprint: fingerprintTool(t) }))
      .sort(byName);
    const last = await store.lastSnapshot(server.alias);
    const current = new Map(tools.map((t) => [t.name, t]));
    if (last !== undefined && sameSnapshot(last, snapshot)) {
      cache.set(server.alias, current);
      return 'unchanged';
    }
    const diffs = computeFieldDiffs(last, tools, cache.get(server.alias));
    await store.appendHistory(server.alias, { atMs: o.now(), kind: 'change', snapshot, ...diffs });
    cache.set(server.alias, current);
    return 'change';
  } catch {
    return 'store_error';
  }
}

/**
 * Polls every configured server once, one after another. A `change` row is appended only when the
 * sorted fingerprint set differs from the last stored snapshot; an unreachable server appends an
 * `unreachable` row with a reason code and leaves the snapshot alone. Never throws for one bad server.
 * A call that starts while another is using the same store does nothing and returns `skipped: true`.
 */
export async function pollOnce(
  servers: readonly TrackerServerConfig[],
  store: TrackerHistoryStore,
  connector: UpstreamConnector,
  options: PollOptions = {},
): Promise<{ skipped: boolean; results: PollResult[] }> {
  if (inFlight.has(store)) return { skipped: true, results: [] };
  inFlight.add(store);
  try {
    let cache = options.toolCache ?? defaultCaches.get(store);
    if (cache === undefined) {
      cache = new Map();
      defaultCaches.set(store, cache);
    }
    const o = { now: options.now ?? Date.now, timeoutMs: options.timeoutMs ?? DEFAULT_POLL_TIMEOUT_MS };
    const results: PollResult[] = [];
    for (const server of servers) {
      results.push({ alias: server.alias, outcome: await pollServer(server, store, connector, o, cache) });
    }
    return { skipped: false, results };
  } finally {
    inFlight.delete(store);
  }
}
