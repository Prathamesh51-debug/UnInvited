import { execSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const hooksDir = path.join(repo, 'scripts', 'hooks');
const startLauncher = path.join(hooksDir, 'task-start.mjs');
const endLauncher = path.join(hooksDir, 'task-end.mjs');

// The launchers run bin/uninvited.mjs (compiled dist), so build when dist is missing or older than src.
const gatewayDir = path.join(repo, 'packages', 'gateway');
const builtFile = path.join(gatewayDir, 'dist', 'task-token.js');
const authorityDist = path.join(repo, 'packages', 'authority', 'dist', 'index.js');

function newestMtime(dir: string): number {
  let newest = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    newest = Math.max(newest, e.isDirectory() ? newestMtime(p) : statSync(p).mtimeMs);
  }
  return newest;
}

function ensureBuilt(): void {
  if (
    existsSync(builtFile) &&
    existsSync(authorityDist) &&
    readFileSync(builtFile, 'utf8').includes('unlocated') &&
    statSync(builtFile).mtimeMs >= newestMtime(path.join(gatewayDir, 'src'))
  ) {
    return;
  }
  execSync('pnpm --filter @uninvited/gateway build', {
    cwd: repo,
    stdio: 'ignore',
    env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' },
  });
}

beforeAll(() => {
  delete process.env.NODE_ENV;
  ensureBuilt();
}, 300_000);

const TASKS = `# Plan\n\n- [-] 1. Do it\n  - Edit \`packages/demo/src/\` only\n\n- [ ] 2. Other\n`;

const temps: string[] = [];
afterEach(async () => {
  for (const d of temps.splice(0)) await rm(d, { recursive: true, force: true });
});

async function workspace(tasks = TASKS) {
  const ws = await mkdtemp(path.join(tmpdir(), 'uninv-launch-'));
  const home = await mkdtemp(path.join(tmpdir(), 'uninv-home-'));
  temps.push(ws, home);
  await mkdir(path.join(ws, '.kiro', 'specs', 's1'), { recursive: true });
  await writeFile(path.join(ws, '.kiro', 'specs', 's1', 'tasks.md'), tasks);
  return { ws, home };
}

function launch(script: string, event: unknown, home: string, extraEnv: Record<string, string> = {}) {
  const env: Record<string, string | undefined> = { ...process.env, HOME: home, USERPROFILE: home, ...extraEnv };
  delete env.UNINVITED_TASK;
  Object.assign(env, extraEnv);
  const r = spawnSync(process.execPath, [script], {
    input: JSON.stringify(event),
    env,
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    timeout: 60000,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

async function state(ws: string) {
  return JSON.parse(await readFile(path.join(ws, '.uninvited', 'task-state.json'), 'utf8')) as { status: string };
}

describe('launcher source', () => {
  for (const file of [startLauncher, endLauncher]) {
    const name = path.basename(file);
    const src = readFileSync(file, 'utf8');
    it(`${name} uses Node built-ins, no shell, ignored stdin, and the repo root from import.meta.url`, () => {
      const specs = [...src.matchAll(/^import\s.*?from\s+'([^']+)'/gm)].map((m) => m[1]!);
      for (const s of specs) expect(s.startsWith('node:') || s === './task-hook-lib.mjs' || s === './hook-stdin.mjs').toBe(true);
      expect(src).toContain('process.execPath');
      expect(src).toContain('shell: false');
      expect(src).toContain("stdio: ['ignore', 'pipe', 'pipe']");
      expect(src).toContain('import.meta.url');
      expect(src).not.toMatch(/shell:\s*true/);
    });
  }
});

describe('hook files', () => {
  const read = (n: string) => JSON.parse(readFileSync(path.join(repo, '.kiro', 'hooks', n), 'utf8'));
  it.each([
    ['uninvited-task-start.json', 'PreTaskExec', 'node scripts/hooks/task-start.mjs'],
    ['uninvited-task-end.json', 'PostTaskExec', 'node scripts/hooks/task-end.mjs'],
  ])('%s ships disabled with the right trigger and says shell is not guarded', (file, trigger, command) => {
    const doc = read(file);
    expect(doc.version).toBe('v1');
    expect(doc.hooks).toHaveLength(1);
    const h = doc.hooks[0];
    expect(h.trigger).toBe(trigger);
    expect(h.enabled).toBe(false);
    expect(h.action).toEqual({ type: 'command', command });
    expect(h.description).toMatch(/does not guard shell/i);
    expect(typeof h.timeout).toBe('number');
  });
});

// Each launcher spawns a Node child that loads Biscuit; under a full parallel run 5 s is too short.
describe('launchers on a temp workspace', { timeout: 60_000 }, () => {
  it('task-start mints for a located task, exits 0, and prints no token', async () => {
    const { ws, home } = await workspace();
    const r = launch(startLauncher, { hook_event_name: 'PreTaskExec', cwd: ws }, home);
    expect(r.code).toBe(0);
    expect((await state(ws)).status).toBe('active');
    const token = (await readFile(path.join(ws, '.uninvited', 'task-token'), 'utf8')).trim();
    expect(token.length).toBeGreaterThan(20);
    expect(r.out).not.toContain(token);
    expect(r.out).toContain('/packages/demo/src/');
  });

  it('task-start writes state unlocated when no task can be located', async () => {
    const { ws, home } = await workspace('- [ ] 1. a\n- [ ] 2. b\n');
    const r = launch(startLauncher, { cwd: ws }, home);
    expect(r.code).toBe(0);
    expect((await state(ws)).status).toBe('unlocated');
  });

  it('task-start exits 0 and writes state empty when the task names no path', async () => {
    const { ws, home } = await workspace('- [-] 1. Think about things\n');
    const r = launch(startLauncher, { cwd: ws }, home);
    expect(r.code).toBe(0);
    expect((await state(ws)).status).toBe('empty');
  });

  it('task-end ends an active task and exits 0, then reports no active task', async () => {
    const { ws, home } = await workspace();
    launch(startLauncher, { cwd: ws }, home);
    const first = launch(endLauncher, { cwd: ws }, home);
    expect(first.code).toBe(0);
    expect((await state(ws)).status).toBe('ended');
    expect(existsSync(path.join(ws, '.uninvited', 'task-token'))).toBe(false);
    const second = launch(endLauncher, { cwd: ws }, home);
    expect(second.code).toBe(0);
    expect(second.out).toContain('no active task');
  });

  it('both launchers exit 0 on garbage stdin', async () => {
    const { ws, home } = await workspace();
    for (const script of [startLauncher, endLauncher]) {
      const r = spawnSync(process.execPath, [script], {
        input: 'not json',
        env: { ...process.env, HOME: home, USERPROFILE: home },
        encoding: 'utf8',
        shell: false,
        cwd: ws,
        timeout: 60000,
      });
      expect(r.status).toBe(0);
    }
  });
});
