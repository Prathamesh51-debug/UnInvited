import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runScenario, SCENARIOS } from '@uninvited/scenarios';
import type { ScenarioTrace } from '@uninvited/scenarios/trace';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { App } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { createRegistry, randomSandboxId } from '../src/registry.js';
import type { Registry } from '../src/registry.js';
import { send } from './helpers.js';

let dir: string | undefined;
let app: App | undefined;
let registry: Registry | undefined;
afterEach(async () => {
  await app?.close();
  await registry?.close();
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  app = undefined;
  registry = undefined;
  dir = undefined;
});

describe('real runner over HTTP', () => {
  it('runs legit-delegation and ends with an ALLOW', async () => {
    dir = await mkdtemp(join(tmpdir(), 'dash-real-test-'));
    const dist = join(dir, 'dist');
    await mkdir(dist, { recursive: true });
    await writeFile(join(dist, 'index.html'), 'x');
    const config = loadServerConfig({ ALLOWED_HOSTS: '127.0.0.1', DASHBOARD_DIST: dist, SANDBOX_DIR: join(dir, 'sb') });
    await mkdir(config.sandboxDir, { recursive: true });
    registry = createRegistry({
      baseDir: config.sandboxDir,
      maxSandboxes: 5,
      ttlMs: 900_000,
      maxBuffered: 500,
      runTimeoutMs: 20_000,
      maxSubscribers: 5,
      now: Date.now,
      newId: randomSandboxId,
      runner: runScenario,
    });
    app = createApp({ config, registry, scenarios: SCENARIOS, log: () => undefined });
    await new Promise<void>((r) => app!.server.listen(0, '127.0.0.1', r));
    const port = (app.server.address() as AddressInfo).port;

    const id = (JSON.parse((await send(port, 'POST', '/api/sandbox')).text) as { id: string }).id;
    const run = await send(port, 'POST', `/api/sandbox/${id}/scenario/legit-delegation`);
    expect(run.status).toBe(200);
    const trace = JSON.parse(run.text) as ScenarioTrace;
    expect(trace.scenario).toBe('legit-delegation');
    expect(trace.steps.at(-1)?.verdict).toBe('ALLOW');
    expect(trace.denied).toBe(0);
  });
});
