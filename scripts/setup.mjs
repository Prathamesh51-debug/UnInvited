// One-command setup entry point. Node built-ins only. Usage:
//   node scripts/setup.mjs [--config <path>] [--key-dir <path>] [--session <id>]
// Exit 0 success, 1 a command failed, 2 bad Node version or arguments, 3 a file-system error.
// Runs from the repo root. The invitation goes to .uninvited/demo-invitation.txt and is never printed.
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs, setup } from './setup-lib.mjs';

const COMMAND_TIMEOUT_MS = 20 * 60 * 1000;
const TAIL_CHARS = 2000;
const repoRoot = fileURLToPath(new URL('../', import.meta.url));

function killTree(child) {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync(`taskkill /pid ${Number(child.pid)} /T /F`, { shell: true, stdio: 'ignore', windowsHide: true });
  } else {
    child.kill('SIGKILL');
  }
}

/** Short label for a PASS/FAIL line; the command text itself can hold paths only, never a token. */
function label(command) {
  return command.replace(/^node packages\/gateway\/bin\/uninvited\.mjs /, 'uninvited ').split(' --')[0] ?? command;
}

/** Runs one constant command string with a shell (Windows .cmd shims need it) and no stdin. */
function runner(command, o) {
  return new Promise((done) => {
    let stdout = '';
    let tail = '';
    let settled = false;
    const child = spawn(command, {
      cwd: o.cwd,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NODE_ENV: undefined, ...o.env },
      windowsHide: true,
    });
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      console.log(`${code === 0 ? 'PASS' : 'FAIL'} ${label(command)}`);
      // The output tail is shown only for a failed command. `invite` prints the token on success only.
      if (code !== 0 && tail !== '' && !command.includes(' invite ')) console.error(`--- output (last ${TAIL_CHARS} chars) ---\n${tail}\n---`);
      done({ code, stdout });
    };
    // The captured stdout is handed to the library (the invite step's token) and is not echoed.
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      // tsc and pnpm write errors to stdout, so keep a tail of it for the failure message only.
      tail = (tail + chunk.toString()).slice(-TAIL_CHARS);
    });
    child.stderr.on('data', (chunk) => {
      tail = (tail + chunk.toString()).slice(-TAIL_CHARS);
    });
    const timer = setTimeout(() => {
      tail += '\n[setup] timed out';
      killTree(child);
      finish(1);
    }, COMMAND_TIMEOUT_MS);
    child.on('error', (e) => {
      tail += `\n${e.message}`;
      finish(1);
    });
    child.on('close', (code) => finish(code ?? 1));
  });
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (!parsed.ok) {
    console.error(`setup: ${parsed.message}`);
    return 2;
  }
  return setup({
    runner,
    cwd: repoRoot,
    configPath: parsed.options.configPath,
    keyDir: parsed.options.keyDir,
    session: parsed.options.session,
    io: {
      stdout: (s) => process.stdout.write(s),
      stderr: (s) => process.stderr.write(s),
    },
  });
}

process.exitCode = await main();
