// Fresh-clone check: clones the local repo into a temp dir and runs install, typecheck, build, tests,
// one scenario, and a start/stop of `uninvited ui`. Node built-ins only. Usage:
//   node scripts/fresh-clone-check.mjs [--source <dir>] [--keep] [--scenario <name>] [--only a,b]
// Exit 0 all pass, 1 a step failed, 2 bad arguments. Only committed files are cloned.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatReport, parseArgs, planSteps, STEP_NAMES, UI_START_COMMAND } from './fresh-clone-lib.mjs';

const STEP_TIMEOUT_MS = 20 * 60 * 1000;
const UI_WAIT_MS = 60 * 1000;
const TAIL_CHARS = 4000;
const repoRoot = fileURLToPath(new URL('../', import.meta.url));

/** Removes anything after `#secret=` so the console secret never reaches the terminal. */
function redact(text) {
  return text.replace(/#secret=\S*/g, '#secret=<redacted>');
}

function killTree(child) {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    // Signals do not run handlers on Windows, and shell: true leaves cmd.exe as the parent.
    spawnSync(`taskkill /pid ${Number(child.pid)} /T /F`, { shell: true, stdio: 'ignore', windowsHide: true });
  } else {
    child.kill('SIGKILL');
  }
}

/** Runs one constant command string; resolves { ok, tail }. */
function runCommand(command, cwd, extraEnv, timeoutMs) {
  return new Promise((done) => {
    let tail = '';
    let settled = false;
    const child = spawn(command, {
      cwd,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NODE_ENV: undefined, ...extraEnv },
      windowsHide: true,
    });
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done({ ok, tail: redact(tail) });
    };
    const collect = (chunk) => {
      tail = (tail + chunk.toString()).slice(-TAIL_CHARS);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(() => {
      tail += '\n[fresh-clone-check] timed out';
      killTree(child);
      finish(false);
    }, timeoutMs);
    child.on('error', (e) => {
      tail += `\n${e.message}`;
      finish(false);
    });
    child.on('close', (code) => finish(code === 0));
  });
}

/** Starts `uninvited ui --port 0`, waits for the line with `#secret=`, then stops the process tree. */
function runUiStart(cwd, env) {
  return new Promise((done) => {
    let tail = '';
    let buffered = '';
    let sawSecret = false;
    let settled = false;
    const child = spawn(UI_START_COMMAND, {
      cwd,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NODE_ENV: undefined, ...env },
      windowsHide: true,
    });
    let exited = child.exitCode !== null;
    child.on('close', () => {
      exited = true;
      if (!settled && !sawSecret) finish(false, 'console exited before printing its URL');
    });
    const finish = (ok, note) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killTree(child);
      const started = Date.now();
      const check = setInterval(() => {
        if (exited || Date.now() - started > 10000) {
          clearInterval(check);
          const stopped = exited;
          done({
            ok: ok && stopped,
            tail: redact(`${note ?? ''}${stopped ? '' : '\n[fresh-clone-check] console did not exit'}\n${tail}`),
          });
        }
      }, 100);
    };
    const timer = setTimeout(() => finish(false, 'timed out waiting for #secret= line'), UI_WAIT_MS);
    child.stdout.on('data', (chunk) => {
      buffered += chunk.toString();
      if (buffered.includes('#secret=')) {
        sawSecret = true;
        buffered = '';
        finish(true);
      }
    });
    child.stderr.on('data', (chunk) => {
      tail = (tail + chunk.toString()).slice(-TAIL_CHARS);
    });
    child.on('error', (e) => finish(false, e.message));
  });
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2), repoRoot);
  if (!parsed.ok) {
    console.error(`fresh-clone-check: ${parsed.message}`);
    console.error(`usage: node scripts/fresh-clone-check.mjs [--source <dir>] [--keep] [--scenario <name>] [--only ${STEP_NAMES.join(',')}]`);
    return 2;
  }
  const options = parsed.options;
  const source = resolve(options.source);
  const tempRoot = mkdtempSync(join(tmpdir(), 'uninvited-fresh-'));
  const target = join(tempRoot, 'clone');
  const results = [];
  let failed = false;
  try {
    // Local path clone: no network. git is a real executable, so no shell and no interpolation.
    const clone = spawnSync('git', ['clone', '--quiet', '--no-hardlinks', '--', source, target], {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    if (clone.status !== 0) {
      console.error(`fresh-clone-check: git clone failed: ${String(clone.stderr ?? '').trim()}`);
      return 1;
    }
    for (const step of planSteps(options)) {
      if (failed) {
        results.push({ name: step.name, status: 'skip', ms: 0 });
        continue;
      }
      const t0 = Date.now();
      let r = await runCommand(step.command, target, step.env, STEP_TIMEOUT_MS);
      if (r.ok && step.name === 'ui') r = await runUiStart(target, step.env);
      const ms = Date.now() - t0;
      if (r.ok) {
        results.push({ name: step.name, status: 'pass', ms });
      } else {
        failed = true;
        results.push({ name: step.name, status: 'fail', ms });
        console.error(`--- ${step.name} output (last ${TAIL_CHARS} chars) ---\n${r.tail}\n---`);
      }
    }
    const report = formatReport(results);
    console.log(report.text);
    return report.exitCode;
  } finally {
    if (options.keep) {
      console.log(`kept clone at ${target}`);
    } else {
      try {
        rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch (e) {
        console.error(`fresh-clone-check: could not remove ${tempRoot}: ${e.message}`);
      }
    }
  }
}

process.exitCode = await main();
