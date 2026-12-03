// UnInvited PostTaskExec launcher: revokes the task invitation (Node built-ins only).
// Always exits 0 and never prints a token. This hook does not guard shell.
import { spawnSync } from 'node:child_process';
import { readHookInput } from './hook-stdin.mjs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../packages/gateway/bin/uninvited.mjs', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const configPath = join(root, 'uninvited.config.json');

async function main() {
  const raw = await readHookInput(process.stdin);
  /** @type {any} */
  let event = {};
  try {
    const parsed = raw === undefined ? undefined : JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null) event = parsed;
  } catch {
    // unparseable event: treated as no fields
  }
  const cwd = typeof event.cwd === 'string' && event.cwd !== '' ? event.cwd : root;
  const r = spawnSync(process.execPath, [bin, 'task-end', '--dir', join(cwd, '.uninvited'), '--config', configPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
    timeout: 60000,
    encoding: 'utf8',
  });
  if (r.error || r.signal || r.status === null) {
    process.stdout.write('[uninvited] task-end could not run; the invitation expires on its own.\n');
    return;
  }
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.status !== 0) process.stdout.write(`[uninvited] task-end failed (exit ${r.status}); the invitation expires on its own. ${(r.stderr ?? '').trim()}\n`);
}

main()
  .catch(() => process.stdout.write('[uninvited] task-end launcher failed.\n'))
  .finally(() => {
    process.exitCode = 0;
  });
