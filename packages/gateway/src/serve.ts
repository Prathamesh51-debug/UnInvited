import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { defaultKeyDir } from '@uninvited/authority';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createApprovalGate } from './approval/gate.js';
import type { ApprovalGateDeps } from './approval/gate.js';
import { createFileRulesSource } from './approval/file-rules-source.js';
import { createFileApprovalStore } from './approval/file-store.js';
import type { ApprovalGate } from './approval/types.js';
import { createFileAuditSink } from './audit.js';
import type { AuditSink } from './audit.js';
import { setupAuthority } from './authority-check.js';
import { ConfigError, loadConfig } from './config.js';
import type { GatewayConfig } from './config.js';
import { LOCAL_APPROVAL_SCOPE } from './console/local/approvals.js';
import { createGatewayEvents } from './events.js';
import type { GatewayEvents } from './events.js';
import { currentBearerToken, isLoopbackHost, startHttpServe } from './http-serve.js';
import { createGateway } from './proxy.js';
import { startLocalWebhooks } from './webhooks/attach.js';
import type { LocalWebhooksHandle } from './webhooks/attach.js';

export interface LocalApprovalGateOptions {
  events: GatewayEvents;
  /** The sink the gateway writes to, so approval lines land in the same log. */
  audit: AuditSink;
  /** Test hooks, passed to the gate. */
  gate?: Pick<ApprovalGateDeps, 'now' | 'sleep' | 'pollMs'>;
}

/**
 * Builds the local approval gate: file store in `config.approvalDir` (scope 'local', the one the
 * console port uses), rules re-read from the config file. Returns undefined when the config file has
 * no `approvals` section and `taint.mode` is not `approve`, so the gateway behaves as before.
 */
export async function createLocalApprovalGate(
  config: GatewayConfig,
  configPath: string,
  o: LocalApprovalGateOptions,
): Promise<ApprovalGate | undefined> {
  const file = resolve(configPath);
  const raw: unknown = JSON.parse(await readFile(file, 'utf8'));
  const hasApprovals = typeof raw === 'object' && raw !== null && Object.hasOwn(raw, 'approvals');
  // Taint in `approve` mode holds calls through the gate even when the config has no `approvals` key.
  if (!hasApprovals && config.taint?.mode !== 'approve') return undefined;
  const store = await createFileApprovalStore(LOCAL_APPROVAL_SCOPE, { dir: config.approvalDir ?? '' });
  return createApprovalGate({
    store,
    rules: createFileRulesSource(file),
    resources: config.resources,
    events: o.events,
    audit: o.audit,
    ...o.gate,
  });
}

export const DEFAULT_CONFIG = 'uninvited.config.json';
export const DEFAULT_HTTP_PORT = 8787;

/** Output callback for the one HTTP-mode stdout line; the bin passes it so this module never touches the stdout stream. */
export interface ServeIo {
  stdout?: (text: string) => void;
}

export interface ServeArgs {
  config: string;
  keyDir?: string;
  /** Present only with --http. An unset port or host falls back to PORT/HOST, then the defaults. */
  http?: { port?: number; host?: string };
}

const PORT_RE = /^(0|[1-9][0-9]{0,4})$/;

function parsePort(text: string): number | undefined {
  if (!PORT_RE.test(text)) return undefined;
  const n = Number(text);
  return n <= 65535 ? n : undefined;
}

const NEEDS: Record<string, string> = {
  '--config': 'a path',
  '--key-dir': 'a path',
  '--port': 'a port number',
  '--host': 'a host name',
};

/**
 * Parses `[--config <path>] [--key-dir <path>] [--http [--port <n>] [--host <name>]]`.
 * Strict: unknown arguments, repeated flags, and --port/--host without --http are errors.
 */
export function parseServeArgs(args: readonly string[]): ServeArgs | { error: string } {
  let config = DEFAULT_CONFIG;
  let keyDir: string | undefined;
  let http = false;
  let port: number | undefined;
  let host: string | undefined;
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i] as string;
    if (flag !== '--http' && NEEDS[flag] === undefined) {
      return { error: `unknown argument ${JSON.stringify(flag)}` };
    }
    if (seen.has(flag)) return { error: `${flag} given more than once` };
    seen.add(flag);
    if (flag === '--http') {
      http = true;
      continue;
    }
    const v = args[i + 1];
    if (v === undefined || v === '' || v.startsWith('--')) return { error: `${flag} needs ${NEEDS[flag]}` };
    i++;
    if (flag === '--config') config = v;
    else if (flag === '--key-dir') keyDir = v;
    else if (flag === '--host') host = v;
    else {
      port = parsePort(v);
      if (port === undefined) return { error: `--port must be an integer from 0 to 65535, got ${JSON.stringify(v)}` };
    }
  }
  if (!http && (port !== undefined || host !== undefined)) return { error: '--port and --host need --http' };
  const out: ServeArgs = keyDir === undefined ? { config } : { config, keyDir };
  if (http) {
    const h: { port?: number; host?: string } = {};
    if (port !== undefined) h.port = port;
    if (host !== undefined) h.host = host;
    out.http = h;
  }
  return out;
}

/**
 * Runs the gateway on stdio until the agent disconnects or a signal arrives.
 * Stdout carries only JSON-RPC, so diagnostics use console.error.
 * With --http it serves over HTTP instead (see runServeHttp).
 */
export async function runServe(args: readonly string[], io: ServeIo = {}): Promise<number> {
  const parsed = parseServeArgs(args);
  if ('error' in parsed) {
    console.error(`uninvited serve: ${parsed.error}`);
    return 2;
  }
  if (parsed.http !== undefined) return runServeHttp(parsed, parsed.http, io);
  let gateway;
  let webhooks: LocalWebhooksHandle | undefined;
  try {
    const config = await loadConfig(resolve(parsed.config));
    const authority = await setupAuthority(config, {
      env: process.env,
      keyDir: parsed.keyDir === undefined ? defaultKeyDir() : resolve(parsed.keyDir),
    });
    const events = createGatewayEvents();
    webhooks = await startLocalWebhooks(parsed.config, events);
    const audit = createFileAuditSink(config.auditLog);
    const approvalGate = await createLocalApprovalGate(config, parsed.config, { events, audit });
    gateway = createGateway({
      config,
      events,
      audit,
      ...(authority === undefined ? {} : { authority: authority.check }),
      ...(authority?.narrow === undefined ? {} : { narrow: authority.narrow }),
      ...(approvalGate === undefined ? {} : { approvalGate }),
    });
    await gateway.start();
  } catch (e) {
    await webhooks?.close().catch(() => {});
    await gateway?.close().catch(() => {});
    const message = e instanceof ConfigError ? e.message : e instanceof Error ? e.message : 'unknown error';
    console.error(`uninvited serve: ${message}`);
    return 1;
  }
  const gw = gateway;
  let done!: () => void;
  const closed = new Promise<void>(resolve => { done = resolve; });
  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    const report = (e: unknown): void => {
      console.error(`uninvited serve: close failed: ${e instanceof Error ? e.message : 'unknown error'}`);
    };
    void Promise.resolve().then(() => webhooks?.close()).catch(report)
      .then(() => gw.close()).catch(report).finally(done);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.stdin.once('end', stop);
  try {
    await gw.connect(new StdioServerTransport());
    console.error('uninvited: gateway ready on stdio');
    await closed;
    return 0;
  } catch (e) {
    console.error(`uninvited serve: ${e instanceof Error ? e.message : 'unknown error'}`);
    stop();
    await closed;
    return 1;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    process.stdin.off('end', stop);
  }
}

/**
 * Runs the gateway over HTTP until SIGINT or SIGTERM. Stdout carries one JSON line once the port is
 * bound; everything else goes to stderr. Flags win over the HOST and PORT variables. The invitation
 * comes from each request's Authorization header, never from UNINVITED_TOKEN.
 */
async function runServeHttp(parsed: ServeArgs, http: NonNullable<ServeArgs['http']>, io: ServeIo): Promise<number> {
  const env = process.env;
  const host = http.host ?? (env['HOST'] !== undefined && env['HOST'] !== '' ? env['HOST'] : '127.0.0.1');
  let port = http.port;
  if (port === undefined) {
    const fromEnv = env['PORT'];
    if (fromEnv === undefined || fromEnv === '') port = DEFAULT_HTTP_PORT;
    else {
      port = parsePort(fromEnv);
      if (port === undefined) {
        console.error('uninvited serve: PORT must be an integer from 0 to 65535');
        return 2;
      }
    }
  }
  const allowedHosts = (env['ALLOWED_HOSTS'] ?? '')
    .split(',')
    .map((h) => h.trim())
    .filter((h) => h !== '');
  if (!isLoopbackHost(host) && allowedHosts.length === 0) {
    console.error(`uninvited serve: ALLOWED_HOSTS is required to bind the non-loopback host ${JSON.stringify(host)}`);
    return 2;
  }

  const events = createGatewayEvents();
  let gateway;
  let webhooks: LocalWebhooksHandle | undefined;
  let authorizeEvents: ((token: string) => Promise<boolean>) | undefined;
  try {
    const config = await loadConfig(resolve(parsed.config));
    const authority = await setupAuthority(config, {
      env,
      keyDir: parsed.keyDir === undefined ? defaultKeyDir() : resolve(parsed.keyDir),
      getToken: currentBearerToken,
    });
    authorizeEvents = authority?.authorizeEvents;
    webhooks = await startLocalWebhooks(parsed.config, events);
    const audit = createFileAuditSink(config.auditLog);
    const approvalGate = await createLocalApprovalGate(config, parsed.config, { events, audit });
    gateway = createGateway({
      config,
      events,
      audit,
      ...(authority === undefined ? {} : { authority: authority.check }),
      ...(authority?.narrow === undefined ? {} : { narrow: authority.narrow }),
      ...(approvalGate === undefined ? {} : { approvalGate }),
    });
    await gateway.start();
  } catch (e) {
    await webhooks?.close().catch(() => {});
    console.error(`uninvited serve: ${e instanceof Error ? e.message : 'unknown error'}`);
    return 1;
  }
  const gw = gateway;
  let handle;
  try {
    handle = await startHttpServe({
      gateway: gw,
      port,
      host,
      allowedHosts,
      events,
      ...(authorizeEvents === undefined ? {} : { authorizeEvents }),
    });
  } catch (e) {
    console.error(`uninvited serve: ${e instanceof Error ? e.message : 'unknown error'}`);
    await webhooks?.close().catch(() => {});
    await gw.close().catch(() => {});
    return 1;
  }
  const h = handle;
  const closed = new Promise<void>((done) => {
    const stop = (): void => {
      h.close()
        .then(() => webhooks?.close())
        .then(() => gw.close())
        .then(done, (e: unknown) => {
          console.error(`uninvited serve: close failed: ${e instanceof Error ? e.message : 'unknown error'}`);
          done();
        });
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  io.stdout?.(`${JSON.stringify({ event: 'listening', host, port: h.port })}\n`);
  await closed;
  return 0;
}
