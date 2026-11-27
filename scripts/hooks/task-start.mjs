// UnInvited PreTaskExec launcher: mints a task-scoped write invitation (Node built-ins only).
// Always exits 0 (a blocked task start would stop read-only work; the write guard blocks writes
// when the state is empty, unlocated, or error). Prints the scope summary or a failure reason,
// never a token. This hook does not guard shell.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { locateTask } from './task-hook-lib.mjs';

const STDIN_LIMIT_MS = 5000;
const bin = fileURLToPath(new URL('../../packages/gateway/bin/uninvited.mjs', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const configPath = join(root, 'uninvited.config.json');

/** @returns {Promise<string | undefined>} undefined on timeout or error */
function readStdin() {
  return new Promise((resolve) => {
    /** @type {Buffer[]} */
    const chunks = [];
    const timer = setTimeout(() => resolve(undefined), STDIN_LIMIT_MS);
    process.stdin.on('data', (c) => chunks.push(Buffer.from(c)));
    process.stdin.on('end', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    process.stdin.on('error', () => {
      clearTimeout(timer);
      resolve(undefined);
    });
  });
}

/** @param {string} cwd */
function readSpecs(cwd) {
  const specsDir = join(cwd, '.kiro', 'specs');
  /** @type {Array<{ tasksPath: string, text: string }>} */
  const out = [];
  for (const entry of readdirSync(specsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const tasksPath = join(specsDir, entry.name, 'tasks.md');
    try {
      out.push({ tasksPath, text: readFileSync(tasksPath, 'utf8') });
    } catch {
      // no tasks.md in this spec
    }
  }
  return out;
}

/** @param {string[]} args @returns {{ code: number, stdout: string, stderr: string }} */
function runBin(args) {
  const r = spawnSync(process.execPath, [bin, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
    timeout: 60000,
    encoding: 'utf8',
  });
  if (r.error || r.signal || r.status === null) return { code: 1, stdout: '', stderr: 'could not run uninvited' };
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** @param {{ code: number, stdout: string, stderr: string }} r @param {string} what */
function report(r, what) {
  if (r.stdout !== '') process.stdout.write(r.stdout);
  if (r.code !== 0 && r.code !== 1) process.stdout.write(`[uninvited] ${what} failed (exit ${r.code}); writes stay blocked. ${r.stderr.trim()}\n`);
}

async function main() {
  const raw = await readStdin();
  /** @type {any} */
  let event = {};
  try {
    const parsed = raw === undefined ? undefined : JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null) event = parsed;
  } catch {
    // unparseable event: treated as no fields
  }
  const cwd = typeof event.cwd === 'string' && event.cwd !== '' ? event.cwd : root;
  const dir = join(cwd, '.uninvited');
  const located = locateTask({ ...event, cwd }, process.env, () => readSpecs(cwd));
  if (located === undefined) {
    report(runBin(['task-end', '--dir', dir, '--config', configPath]), 'task-end');
    report(runBin(['task-start', '--unlocated', '--dir', dir]), 'task-start');
    process.stdout.write('[uninvited] could not identify the task, so write invitations are off for it. Set UNINVITED_TASK=<tasks.md path>#<task id>. Shell is not guarded.\n');
    return;
  }
  report(
    runBin(['task-start', located.tasksPath, located.taskId, '--dir', dir, '--config', configPath]),
    'task-start',
  );
}

main()
  .catch(() => process.stdout.write('[uninvited] task-start launcher failed; writes stay blocked.\n'))
  .finally(() => {
    process.exitCode = 0;
  });
