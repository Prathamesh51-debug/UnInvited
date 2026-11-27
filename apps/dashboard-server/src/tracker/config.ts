import { createHostedPolicy } from '@uninvited/gateway/hosted';
import { ConfigError } from '../config.js';
import type { Env } from '../config.js';

/** One operator-configured public server. Visitors never supply these. */
export interface TrackerServerConfig {
  alias: string;
  url: string;
}

export interface TrackerConfig {
  servers: TrackerServerConfig[];
  intervalMs: number;
  /** True only when the list is non-empty. */
  enabled: boolean;
}

export const TRACKER_SERVERS_VAR = 'TRACKER_SERVERS';
export const TRACKER_INTERVAL_VAR = 'TRACKER_INTERVAL_MS';
export const DEFAULT_TRACKER_INTERVAL_MS = 3_600_000;
export const MIN_TRACKER_INTERVAL_MS = 60_000;
export const MAX_TRACKER_INTERVAL_MS = 86_400_000;
export const MAX_TRACKER_SERVERS = 20;

const ALIAS = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

function parseInterval(env: Env): number {
  const raw = env[TRACKER_INTERVAL_VAR];
  if (raw === undefined || raw === '') return DEFAULT_TRACKER_INTERVAL_MS;
  const n = Number(raw);
  if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(n) || n < MIN_TRACKER_INTERVAL_MS || n > MAX_TRACKER_INTERVAL_MS) {
    throw new ConfigError(TRACKER_INTERVAL_VAR, `must be an integer from ${MIN_TRACKER_INTERVAL_MS} to ${MAX_TRACKER_INTERVAL_MS}`);
  }
  return n;
}

function bad(message: string): ConfigError {
  return new ConfigError(TRACKER_SERVERS_VAR, message);
}

/**
 * Reads the tracker list from TRACKER_SERVERS (a JSON array of {alias, url}) and TRACKER_INTERVAL_MS.
 * Operator-only; ships empty. Each URL passes the hosted policy's parseUrl here, so a bad entry stops
 * startup. Error messages name the entry index and never echo a URL or any other value.
 */
export function loadTrackerConfig(env: Env): TrackerConfig {
  const intervalMs = parseInterval(env);
  const raw = env[TRACKER_SERVERS_VAR];
  if (raw === undefined || raw.trim() === '') return { servers: [], intervalMs, enabled: false };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw bad('must be a JSON array of {alias, url}');
  }
  if (!Array.isArray(parsed)) throw bad('must be a JSON array of {alias, url}');
  if (parsed.length > MAX_TRACKER_SERVERS) throw bad(`at most ${MAX_TRACKER_SERVERS} entries`);

  const policy = createHostedPolicy();
  const seen = new Set<string>();
  const servers: TrackerServerConfig[] = [];
  parsed.forEach((entry: unknown, i: number) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) throw bad(`entry ${i} must be an object`);
    const e = entry as Record<string, unknown>;
    const keys = Object.keys(e);
    if (keys.length !== 2 || !keys.includes('alias') || !keys.includes('url')) {
      throw bad(`entry ${i} must have exactly alias and url`);
    }
    const { alias, url } = e;
    if (typeof alias !== 'string' || !ALIAS.test(alias)) throw bad(`entry ${i} has an invalid alias`);
    const key = alias.toLowerCase();
    if (seen.has(key)) throw bad(`entry ${i} repeats an alias`);
    if (typeof url !== 'string') throw bad(`entry ${i} has an invalid url`);
    try {
      policy.parseUrl(url);
    } catch {
      throw bad(`entry ${i} has a url the hosted policy rejects`);
    }
    seen.add(key);
    servers.push({ alias, url });
  });
  return { servers, intervalMs, enabled: servers.length > 0 };
}
