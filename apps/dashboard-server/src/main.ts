import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createAuthority } from '@uninvited/authority';
import { createHostedConnector, createSqliteTrackerStore, createSqliteWorkspaceStore } from '@uninvited/gateway/hosted';
import type { TrackerHistoryStore, WorkspaceStore } from '@uninvited/gateway/hosted';
import { runScenario, SCENARIOS } from '@uninvited/scenarios';
import { createApp } from './app.js';
import { ConfigError, loadServerConfig } from './config.js';
import { createDemoUpstream } from './hosted/demo.js';
import type { HostedRuntime } from './hosted/routes.js';
import { createRegistry, randomSandboxId } from './registry.js';
import { loadTrackerConfig } from './tracker/config.js';
import { startTracker } from './tracker/start.js';
import type { TrackerHandle } from './tracker/start.js';

const SWEEP_MS = 30_000;

async function main(): Promise<void> {
  let config;
  try {
    config = loadServerConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`config error: ${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }
  await mkdir(config.sandboxDir, { recursive: true, mode: 0o700 });
  const registry = createRegistry({
    baseDir: config.sandboxDir,
    maxSandboxes: config.maxSandboxes,
    ttlMs: config.sandboxTtlMs,
    maxBuffered: 500,
    runTimeoutMs: 20_000,
    maxSubscribers: 5,
    now: Date.now,
    newId: randomSandboxId,
    runner: runScenario,
  });
  await registry.purgeStale();
  const sweeper = setInterval(() => {
    void registry.sweep();
  }, SWEEP_MS);
  sweeper.unref();

  // Hosted mode: a config error above already stopped startup before any port was bound. A store that
  // cannot open is fatal too, so data loss is never a silent fallback to memory.
  let store: WorkspaceStore | undefined;
  let hosted: HostedRuntime | undefined;
  if (config.hosted !== undefined) {
    try {
      await mkdir(config.hosted.dataDir, { recursive: true, mode: 0o700 });
      store = createSqliteWorkspaceStore(join(config.hosted.dataDir, 'uninvited.sqlite'), { auditRows: config.hosted.auditRows });
    } catch {
      process.stderr.write('config error: DATA_DIR: cannot open the workspace database\n');
      process.exit(1);
    }
    hosted = { store, authority: await createAuthority(), demo: createDemoUpstream() };
  }

  // Tracker: hosted mode only, and only with a non-empty TRACKER_SERVERS list. A bad entry stops startup.
  let tracker: TrackerHandle | undefined;
  let trackerStore: TrackerHistoryStore | undefined;
  let trackerServers: { alias: string }[] | undefined;
  if (config.hosted !== undefined) {
    let trackerConfig;
    try {
      trackerConfig = loadTrackerConfig(process.env);
    } catch (err) {
      if (err instanceof ConfigError) {
        process.stderr.write(`config error: ${err.message}\n`);
        process.exit(1);
      }
      throw err;
    }
    if (trackerConfig.enabled) {
      try {
        trackerStore = createSqliteTrackerStore(join(config.hosted.dataDir, 'uninvited.sqlite'));
      } catch {
        process.stderr.write('config error: DATA_DIR: cannot open the tracker history\n');
        process.exit(1);
      }
      trackerServers = trackerConfig.servers.map((s) => ({ alias: s.alias }));
      tracker = startTracker({ config: trackerConfig, store: trackerStore, connector: createHostedConnector() });
    }
  }

  const app = createApp({
    config,
    registry,
    scenarios: SCENARIOS,
    ...(hosted === undefined ? {} : { hosted }),
    ...(trackerStore === undefined || trackerServers === undefined ? {} : { tracker: { servers: trackerServers, store: trackerStore } }),
  });
  await new Promise<void>((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(config.port, config.host, resolve);
  });
  const addr = app.server.address();
  const port = typeof addr === 'object' && addr !== null ? addr.port : config.port;
  process.stdout.write(`${JSON.stringify({ listening: `${config.host}:${port}` })}\n`);

  let closing = false;
  const shutdown = (): void => {
    if (closing) return;
    closing = true;
    clearInterval(sweeper);
    const trackerStopped = tracker?.stop();
    void app
      .close()
      .then(() => registry.close())
      .then(() => store?.close())
      .then(() => trackerStopped)
      .then(() => trackerStore?.close())
      .finally(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err: unknown) => {
  process.stderr.write(`fatal: ${err instanceof Error ? err.name : 'error'}\n`);
  process.exit(1);
});
