import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CryptoError, MASTER_KEY_VAR, deriveSubkeys } from '@uninvited/gateway/hosted';
import type { Subkeys } from '@uninvited/gateway/hosted';
import { parseHostPort } from './hosts.js';

export class ConfigError extends Error {
  readonly variable: string;
  constructor(variable: string, message: string) {
    super(`${variable}: ${message}`);
    this.name = 'ConfigError';
    this.variable = variable;
  }
}

/** Hosted-mode settings. Present only when HOSTED_MODE=1. */
export interface HostedConfig {
  /** Subkeys derived from UNINVITED_MASTER_KEY. The master key text is not kept. */
  keys: Subkeys;
  dataDir: string;
  /** True only when the operator declared persistent storage (DATA_PERSISTENT=1). */
  persistent: boolean;
  /** Public origin for gateway URLs. Undefined: derived per request from the validated Host header. */
  publicBaseUrl: string | undefined;
  maxWorkspaces: number;
  idleTtlMs: number;
  /** Workspace creations one IP may burst; then one more per minute. */
  createMax: number;
  maxServers: number;
  maxTools: number;
  maxInvitations: number;
  callsPerMinute: number;
  auditRows: number;
}

export interface ServerConfig {
  host: string;
  port: number;
  allowedHosts: string[];
  dashboardDist: string;
  sandboxDir: string;
  maxSandboxes: number;
  sandboxTtlMs: number;
  hsts: boolean;
  clientIpHeader: string | undefined;
  hosted?: HostedConfig;
}

export type Env = Readonly<Record<string, string | undefined>>;

const DEFAULT_ALLOWED = ['localhost', '127.0.0.1'];
const HEADER_NAME = /^[a-z0-9-]+$/i;

export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase();
  const bare = h.startsWith('[') && h.endsWith(']') ? h.slice(1, -1) : h;
  return bare === 'localhost' || bare === '::1' || /^127(\.[0-9]{1,3}){3}$/.test(bare);
}

function positiveInt(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    throw new ConfigError(name, 'must be a positive integer');
  }
  return Number(raw);
}

function parsePort(env: Env): number {
  const raw = env['PORT'];
  if (raw === undefined || raw === '') return 8080;
  if (!/^(0|[1-9][0-9]{0,4})$/.test(raw) || Number(raw) > 65535) {
    throw new ConfigError('PORT', 'must be an integer from 0 to 65535');
  }
  return Number(raw);
}

function flag(env: Env, name: string): boolean {
  const raw = env[name];
  if (raw === undefined || raw === '' || raw === '0') return false;
  if (raw === '1') return true;
  throw new ConfigError(name, 'must be 0 or 1');
}

function loadHostedConfig(env: Env): HostedConfig {
  let keys: Subkeys;
  try {
    keys = deriveSubkeys(env[MASTER_KEY_VAR]);
  } catch (err) {
    if (err instanceof CryptoError) throw new ConfigError(MASTER_KEY_VAR, 'must be base64 of exactly 32 bytes');
    throw err;
  }
  const dataDir = env['DATA_DIR'];
  const base = env['PUBLIC_BASE_URL'];
  let publicBaseUrl: string | undefined;
  if (base !== undefined && base !== '') {
    let u: URL;
    try {
      u = new URL(base);
    } catch {
      throw new ConfigError('PUBLIC_BASE_URL', 'must be an http(s) origin');
    }
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username !== '' || u.password !== '') {
      throw new ConfigError('PUBLIC_BASE_URL', 'must be an http(s) origin');
    }
    publicBaseUrl = u.origin;
  }
  return {
    keys,
    dataDir: dataDir !== undefined && dataDir !== '' ? dataDir : join(tmpdir(), 'uninvited-hosted'),
    persistent: flag(env, 'DATA_PERSISTENT'),
    publicBaseUrl,
    maxWorkspaces: positiveInt(env, 'MAX_WORKSPACES', 500),
    idleTtlMs: positiveInt(env, 'WORKSPACE_IDLE_TTL_MS', 7 * 24 * 3_600_000),
    createMax: positiveInt(env, 'WORKSPACE_CREATE_MAX', 5),
    maxServers: positiveInt(env, 'WS_MAX_SERVERS', 5),
    maxTools: positiveInt(env, 'WS_MAX_TOOLS', 50),
    maxInvitations: positiveInt(env, 'WS_MAX_INVITATIONS', 50),
    callsPerMinute: positiveInt(env, 'WS_CALLS_PER_MINUTE', 120),
    auditRows: positiveInt(env, 'WS_AUDIT_ROWS', 1000),
  };
}

/** Reads the server configuration from environment variables. Throws ConfigError naming the variable. */
export function loadServerConfig(env: Env): ServerConfig {
  const host = env['HOST'] === undefined || env['HOST'] === '' ? '127.0.0.1' : env['HOST'];
  const port = parsePort(env);
  const loopback = isLoopbackHost(host);

  const rawHosts = env['ALLOWED_HOSTS'];
  const listed = (rawHosts ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const entry of listed) {
    if (parseHostPort(entry) === undefined) throw new ConfigError('ALLOWED_HOSTS', 'entry is not a host or host:port');
  }
  let allowedHosts = listed;
  if (allowedHosts.length === 0) {
    if (!loopback) throw new ConfigError('ALLOWED_HOSTS', 'required when HOST is not a loopback address');
    allowedHosts = [...DEFAULT_ALLOWED];
  }

  const hstsRaw = env['HSTS'];
  if (hstsRaw !== undefined && hstsRaw !== '' && hstsRaw !== '0' && hstsRaw !== '1') {
    throw new ConfigError('HSTS', 'must be 0 or 1');
  }

  const header = env['CLIENT_IP_HEADER'];
  if (header !== undefined && header !== '' && !HEADER_NAME.test(header)) {
    throw new ConfigError('CLIENT_IP_HEADER', 'must be a header name');
  }

  const hosted = flag(env, 'HOSTED_MODE');
  const dist = env['DASHBOARD_DIST'];
  const sandboxDir = env['SANDBOX_DIR'];
  return {
    host,
    port,
    allowedHosts,
    dashboardDist: dist !== undefined && dist !== '' ? dist : fileURLToPath(new URL('../../dashboard/dist', import.meta.url)),
    sandboxDir: sandboxDir !== undefined && sandboxDir !== '' ? sandboxDir : join(tmpdir(), 'uninvited-sandboxes'),
    maxSandboxes: positiveInt(env, 'MAX_SANDBOXES', 50),
    sandboxTtlMs: positiveInt(env, 'SANDBOX_TTL_MS', 900_000),
    hsts: hstsRaw === '1',
    clientIpHeader: header !== undefined && header !== '' ? header.toLowerCase() : undefined,
    ...(hosted ? { hosted: loadHostedConfig(env) } : {}),
  };
}
