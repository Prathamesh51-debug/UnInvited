import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHostPort } from './hosts.js';

export class ConfigError extends Error {
  readonly variable: string;
  constructor(variable: string, message: string) {
    super(`${variable}: ${message}`);
    this.name = 'ConfigError';
    this.variable = variable;
  }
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
  };
}
