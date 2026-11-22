// UnInvited write guard: PreToolUse hook for Kiro's write tool (Node built-ins only).
// Allow: exit 0. Block: reason on stderr, exit 2. It guards the write tool only, not shell.
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide } from './guard-write-lib.mjs';

const STDIN_LIMIT_MS = 5000;
const TOKEN_FILE_MAX = 16 * 1024;
const bin = fileURLToPath(new URL('../../packages/gateway/bin/uninvited.mjs', import.meta.url));

/** @param {string} reason */
function block(reason) {
  process.stderr.write(`UnInvited blocked write: ${reason}. This hook guards the write tool only, not shell.\n`);
  process.exit(2);
}

/** @returns {Promise<string | undefined>} undefined on timeout */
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
function loadToken(cwd) {
  const fromEnv = process.env.UNINVITED_WRITE_TOKEN;
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim();
  try {
    const file = join(cwd, '.uninvited', 'write-token');
    if (statSync(file).size > TOKEN_FILE_MAX) return undefined;
    const text = readFileSync(file, 'utf8').trim();
    return text === '' ? undefined : text;
  } catch {
    return undefined;
  }
}

async function main() {
  const raw = await readStdin();
  if (raw === undefined) return block('stdin timeout');
  /** @type {any} */
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return block('invalid event JSON');
  }
  if (typeof event !== 'object' || event === null) return block('invalid event');
  if (typeof event.tool_name === 'string' && event.tool_name.startsWith('mcp_')) process.exit(0);

  const cwd = typeof event.cwd === 'string' ? event.cwd : '';
  const token = loadToken(cwd);
  const runCheck = (/** @type {string} */ resource) => {
    const r = spawnSync(process.execPath, [bin, 'check', /** @type {string} */ (token), 'kiro__write', resource], {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
      timeout: 8000,
      encoding: 'utf8',
    });
    if (r.error || r.signal || r.status === null) return { code: 3, stdout: '' };
    return { code: r.status, stdout: r.stdout ?? '' };
  };
  const decision = decide(event, token, runCheck);
  if (decision.allow) process.exit(0);
  return block(decision.reason);
}

main().catch(() => block('internal error'));
