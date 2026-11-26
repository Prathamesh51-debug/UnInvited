// Spawns the real bin (bin/uninvited.mjs -> dist) with `ui` on an ephemeral loopback port.
import { execSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseUiArgs } from '../../src/console/cli-ui.js';

const pkgDir = fileURLToPath(new URL('../../', import.meta.url));
const bin = path.join(pkgDir, 'bin', 'uninvited.mjs');

function newestMtime(dir: string): number {
  let newest = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    newest = Math.max(newest, e.isDirectory() ? newestMtime(p) : statSync(p).mtimeMs);
  }
  return newest;
}

/** The bin runs the compiled output, so rebuild when dist is missing or older than src. */
function ensureBuilt(): void {
  const entry = path.join(pkgDir, 'dist', 'console', 'cli-ui.js');
  const authorityDist = path.join(pkgDir, '..', 'authority', 'dist', 'index.js');
  if (existsSync(entry) && existsSync(authorityDist) && statSync(entry).mtimeMs >= newestMtime(path.join(pkgDir, 'src'))) return;
  execSync('pnpm --filter @uninvited/gateway build', {
    cwd: path.join(pkgDir, '..', '..'),
    stdio: 'ignore',
    env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' },
  });
}

interface Running {
  child: ChildProcess;
  stdout: () => string;
  stderr: () => string;
  exited: Promise<number | null>;
}

function run(args: string[]): Running {
  const env: NodeJS.ProcessEnv = { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', NO_COLOR: '1' };
  for (const k of ['NODE_ENV', 'HOST', 'ALLOWED_HOSTS', 'PORT']) delete env[k];
  const child = spawn(process.execPath, [bin, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout!.on('data', (d: Buffer) => (out += d.toString('utf8')));
  child.stderr!.on('data', (d: Buffer) => (err += d.toString('utf8')));
  const exited = new Promise<number | null>((resolve) => child.once('close', (code) => resolve(code)));
  return { child, stdout: () => out, stderr: () => err, exited };
}

async function listeningUrl(r: Running): Promise<string> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (r.stdout().includes('\n')) {
      const m = /open (http:\/\/127\.0\.0\.1:\d+\/#secret=\S+)/.exec(r.stdout());
      if (m) return m[1]!;
      throw new Error(`unexpected stdout: ${r.stdout()}`);
    }
    if (r.child.exitCode !== null) throw new Error(`exited early: ${r.stderr()}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('no listening line');
}

let dir: string;
let configPath: string;
let running: Running[];

beforeAll(() => {
  ensureBuilt();
}, 180_000);

beforeEach(async () => {
  running = [];
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-ui-cli-'));
  configPath = path.join(dir, 'uninvited.config.json');
  await writeFile(configPath, JSON.stringify({ version: 1, lockfile: 'uninvited.lock', auditLog: 'audit.jsonl', servers: [{ alias: 'echo', transport: 'http', url: 'http://127.0.0.1:9/mcp' }] }),
  );
});

afterEach(async () => {
  for (const r of running) {
    if (r.child.exitCode === null) r.child.kill('SIGKILL');
    await r.exited;
  }
  await rm(dir, { recursive: true, force: true });
});

describe('parseUiArgs', () => {
  it('accepts --config and --port only, once each', () => {
    expect(parseUiArgs([])).toEqual({ config: 'uninvited.config.json', port: 0 });
    expect(parseUiArgs(['--config', 'a.json', '--port', '8080'])).toEqual({ config: 'a.json', port: 8080 });
    for (const bad of [['--host', '0.0.0.0'], ['--port'], ['--port', '70000'], ['--port', 'x'], ['--config', 'a', '--config', 'b'], ['--config', '--port'], ['extra']]) {
      expect(parseUiArgs(bad)).toHaveProperty('error');
    }
  });
});

describe('uninvited ui (real bin)', () => {
  it('prints one stdout line, exchanges the secret, answers an API route, and shuts down', async () => {
    const r = run(['ui', '--config', configPath, '--port', '0']);
    running.push(r);
    const url = new URL(await listeningUrl(r));
    const secret = url.hash.slice('#secret='.length);
    const base = `http://127.0.0.1:${url.port}`;

    const denied = await fetch(`${base}/api/servers`);
    expect(denied.status).toBe(401);
    const ex = await fetch(`${base}/api/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret }),
    });
    expect(ex.status).toBe(200);
    const { session } = (await ex.json()) as { session: string };
    const servers = await fetch(`${base}/api/servers`, { headers: { Authorization: `Bearer ${session}` } });
    expect(servers.status).toBe(200);
    expect((await servers.json() as { alias: string }[]).map((s) => s.alias)).toEqual(['echo']);
    // The secret is single use.
    const again = await fetch(`${base}/api/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret }),
    });
    expect(again.status).toBe(401);

    r.child.kill('SIGTERM');
    const code = await r.exited;
    // Windows terminates the process without running signal handlers, so the exit code is only checked on POSIX.
    if (process.platform !== 'win32') expect(code).toBe(0);
    const lines = r.stdout().split('\n').filter((l) => l !== '');
    expect(lines).toHaveLength(1);
    expect(r.stderr()).not.toContain(secret);
    expect(r.stderr()).not.toContain(session);
  }, 60_000);

  it('exits 2 with empty stdout for --host, unknown flags, and an unreadable config', async () => {
    for (const args of [['ui', '--host', '0.0.0.0'], ['ui', '--nope'], ['ui', '--port', '99999'], ['ui', '--config', path.join(dir, 'missing.json')]]) {
      const r = run(args);
      running.push(r);
      expect(await r.exited).toBe(2);
      expect(r.stdout()).toBe('');
      // Biscuit's load banner and Node's experimental warning may also appear on stderr.
      expect(r.stderr().split('\n').filter((l) => l.startsWith('uninvited ui:'))).toHaveLength(1);
    }
  }, 60_000);
});
