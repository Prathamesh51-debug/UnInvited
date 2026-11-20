import { mkdir } from 'node:fs/promises';
import { runScenario, SCENARIOS } from '@uninvited/scenarios';
import { createApp } from './app.js';
import { ConfigError, loadServerConfig } from './config.js';
import { createRegistry, randomSandboxId } from './registry.js';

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

  const app = createApp({ config, registry, scenarios: SCENARIOS });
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
    void app
      .close()
      .then(() => registry.close())
      .finally(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err: unknown) => {
  process.stderr.write(`fatal: ${err instanceof Error ? err.name : 'error'}\n`);
  process.exit(1);
});
