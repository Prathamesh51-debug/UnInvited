import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ScenarioTrace } from '@uninvited/scenarios/trace';
import { createApp } from '../src/app.js';
import type { App, AppOptions } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import type { ServerConfig } from '../src/config.js';
import { createRegistry, randomSandboxId } from '../src/registry.js';
import type { Registry, RunnerOptions } from '../src/registry.js';

export interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
}

export function send(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: Buffer | string,
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }),
      );
    });
    req.on('error', reject);
    req.end(body);
  });
}

export const traceOf = (name: string): ScenarioTrace => ({ scenario: name, title: name, steps: [], allowed: 0, denied: 0 });
export const SCENARIO_LIST = [
  { name: 'alpha', title: 'Alpha' },
  { name: 'beta', title: 'Beta' },
];

export interface Harness {
  app: App;
  registry: Registry;
  port: number;
  config: ServerConfig;
  dir: string;
  logs: string[];
  clock: { t: number };
  close(): Promise<void>;
}

export async function startHarness(
  over: {
    runner?: (name: string, o: RunnerOptions) => Promise<ScenarioTrace>;
    ttlMs?: number;
    maxSandboxes?: number;
    runTimeoutMs?: number;
    app?: Partial<AppOptions>;
    scenarios?: { name: string; title: string }[];
  } = {},
): Promise<Harness> {
  const dir = await mkdtemp(join(tmpdir(), 'dash-http-test-'));
  const dist = join(dir, 'dist');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(dist, { recursive: true });
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>t</title>');
  await writeFile(join(dir, 'secret.txt'), 'secret');
  const config = loadServerConfig({
    HOST: '127.0.0.1',
    ALLOWED_HOSTS: '127.0.0.1',
    DASHBOARD_DIST: dist,
    SANDBOX_DIR: join(dir, 'sandboxes'),
  });
  const clock = { t: 1_000_000 };
  const registry = createRegistry({
    baseDir: join(dir, 'sandboxes'),
    maxSandboxes: over.maxSandboxes ?? 50,
    ttlMs: over.ttlMs ?? 900_000,
    maxBuffered: 500,
    runTimeoutMs: over.runTimeoutMs ?? 20_000,
    maxSubscribers: 5,
    now: () => clock.t,
    newId: randomSandboxId,
    runner: over.runner ?? (async (name) => traceOf(name)),
  });
  await (await import('node:fs/promises')).mkdir(join(dir, 'sandboxes'), { recursive: true });
  const logs: string[] = [];
  const app = createApp({
    config,
    registry,
    scenarios: over.scenarios ?? SCENARIO_LIST,
    now: () => clock.t,
    log: (l) => logs.push(l),
    keepAliveMs: 20,
    ...over.app,
  });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = (app.server.address() as AddressInfo).port;
  return {
    app,
    registry,
    port,
    config,
    dir,
    logs,
    clock,
    async close() {
      await app.close();
      await registry.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
