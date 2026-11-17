// Kiro PostFileSave hook: runs the @uninvited/core tests. Node built-ins only.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Constant command: nothing from stdin, the environment, or file paths is ever added to it.
const COMMAND = 'pnpm --filter @uninvited/core test';
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

const child = spawn(COMMAND, {
  cwd: repoRoot,
  // On Windows, pnpm is a .cmd shim. Since CVE-2024-27980, Node starts .cmd/.bat files
  // only through a shell. A single string (no args array) also avoids DEP0190.
  shell: true,
  stdio: ['ignore', 'inherit', 'inherit'],
  env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', NO_COLOR: '1' },
  windowsHide: true,
});

child.on('error', (error) => {
  console.error(`[run-core-tests] could not start "${COMMAND}": ${error.message}`);
  process.exitCode = 1;
});

child.on('close', (code, signal) => {
  if (signal !== null) console.error(`[run-core-tests] "${COMMAND}" was stopped by ${signal}`);
  // A failed start also emits 'close', with a negative errno as the code (-4058 for ENOENT on
  // Windows). Forward only a real exit code; a failed start or a signal gives 1.
  process.exitCode = code !== null && code >= 0 ? code : 1;
});
