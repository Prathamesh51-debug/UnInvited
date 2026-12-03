/**
 * `uninvited task-scope|task-start|task-end` (kiro-task-invitations).
 *
 *   task-scope <tasks.md> <taskId> [--json]
 *     prints the derived scope; reads no key, writes no file. 0 non-empty, 1 empty, 2 bad input.
 *   task-start <tasks.md> <taskId> [--workspace-wide] [--expires 30m] [--max-calls 100]
 *              [--dir <path>] [--config <path>] [--key-dir <path>]
 *     revokes a leftover active token, then mints a `kiro__write` invitation narrowed to the scope into
 *     `<dir>/task-token` (owner-only) and writes `<dir>/task-state.json`. Expiry is at most 4h and the
 *     budget at most 1000 calls. 0 minted, 1 empty scope (state `empty`, no token), 2 bad input,
 *     3 key store, Biscuit, or file error.
 *   task-end [--dir <path>] [--config <path>] [--key-dir <path>]
 *     revokes the token's last block id, deletes the token file, sets state `ended`. 0 (also when no
 *     task is active), 3 on a store or file error.
 * `<dir>` defaults to `.uninvited` under the working directory. Output never contains token or key text.
 */
import { execFile } from 'node:child_process';
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  InvitationError,
  KeyStoreError,
  LoaderError,
  MAX_RESOURCE_PREFIXES,
  createAuthority,
  defaultKeyDir,
  loadOrCreateRootKey,
  loadRootPublicKey,
} from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import type { CliDeps, CliIo } from './cli.js';
import { loadConfig } from './config.js';
import { SpecInputError as BadInput, buildInvitation, parseExpires, parseMaxCalls } from './invitation-spec.js';
import { createFileRevocationStore } from './revocation-store.js';
import { deriveTaskScope, extractTaskBlock } from './task-scope.js';

export interface TaskState {
  version: 1;
  status: 'active' | 'empty' | 'unlocated' | 'error' | 'ended';
  spec?: string;
  taskId?: string;
  prefixes?: string[];
  expiresAt?: string;
  message?: string;
}

const DEFAULT_EXPIRES = '30m';
const MAX_EXPIRES_MS = 4 * 3_600_000;
const DEFAULT_MAX_CALLS = 100;
const MAX_MAX_CALLS = 1000;
const TOKEN_FILE = 'task-token';
const STATE_FILE = 'task-state.json';
const TOKEN_FILE_MAX = 16 * 1024;
const REVOCATION_ID_RE = /^[0-9a-f]{128}$/;

const TASK_USAGE =
  'usage: uninvited task-scope <tasks.md> <taskId> [--json]\n' +
  '       uninvited task-start <tasks.md> <taskId> [--workspace-wide] [--expires 30m] [--max-calls 100] [--dir <path>] [--config <path>] [--key-dir <path>]\n' +
  '       uninvited task-end [--dir <path>] [--config <path>] [--key-dir <path>]';

/** Exit 3: key store, Biscuit, or file error. Messages are fixed text. */
class TaskFailure extends Error {}

const VALUE_FLAGS: Record<string, readonly string[]> = {
  'task-scope': [],
  'task-start': ['--expires', '--max-calls', '--dir', '--config', '--key-dir'],
  'task-end': ['--dir', '--config', '--key-dir'],
};
const BOOLEAN_FLAGS: Record<string, readonly string[]> = {
  'task-scope': ['--json'],
  // `--unlocated` is internal (the PreTaskExec launcher): write state `unlocated` only, no key, no token.
  'task-start': ['--workspace-wide', '--unlocated'],
  'task-end': [],
};

interface Parsed {
  positional: string[];
  values: Map<string, string>;
  bools: Set<string>;
}

function parseArgs(command: string, rest: readonly string[]): Parsed {
  const valueFlags = VALUE_FLAGS[command] ?? [];
  const boolFlags = BOOLEAN_FLAGS[command] ?? [];
  const out: Parsed = { positional: [], values: new Map(), bools: new Set() };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('--')) {
      out.positional.push(a);
    } else if (boolFlags.includes(a)) {
      if (out.bools.has(a)) throw new BadInput(`${a} given twice`);
      out.bools.add(a);
    } else if (valueFlags.includes(a)) {
      const v = rest[++i];
      if (v === undefined) throw new BadInput(`${a} needs a value`);
      if (out.values.has(a)) throw new BadInput(`${a} given twice`);
      out.values.set(a, v);
    } else {
      throw new BadInput(`unknown option: ${a}`);
    }
  }
  return out;
}

async function readTasksText(file: string): Promise<string> {
  try {
    if ((await stat(file)).size > 4 * 1024 * 1024) throw new Error('large');
    return await readFile(file, 'utf8');
  } catch {
    throw new BadInput('cannot read the tasks file');
  }
}

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

/** Restricts the file to the current user: chmod 0600 on POSIX, an ACL for the current user on Windows. */
async function restrictFile(file: string): Promise<void> {
  if (process.platform === 'win32') {
    const user = (await run('whoami', [])).trim();
    if (user === '') throw new Error('empty user');
    await run('icacls', [file, '/inheritance:r', '/grant:r', `${user}:F`]);
  } else {
    await chmod(file, 0o600);
    if (((await stat(file)).mode & 0o077) !== 0) throw new Error('mode too open');
  }
}

/** Creates the file empty, restricts it, then writes the text. On any failure the file is removed. */
async function writeOwnerOnly(file: string, text: string): Promise<void> {
  try {
    await writeFile(file, '', { mode: 0o600 });
    await restrictFile(file);
    await writeFile(file, text);
  } catch {
    await rm(file, { force: true }).catch(() => undefined);
    throw new TaskFailure('cannot write the task token file with owner-only permissions');
  }
}

async function writeState(dir: string, state: TaskState): Promise<void> {
  const file = path.join(dir, STATE_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(tmp, `${JSON.stringify(state)}\n`);
    // Windows can briefly lock a freshly written file (indexer, antivirus); retry the rename.
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmp, file);
        break;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (attempt >= 3 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw e;
        await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
      }
    }
  } catch {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw new TaskFailure('cannot write the task state file');
  }
}

async function readStateStatus(dir: string): Promise<string | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path.join(dir, STATE_FILE), 'utf8'));
    const status = (parsed as { status?: unknown } | null)?.status;
    return typeof status === 'string' ? status : 'error';
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : 'error';
  }
}

interface Ctx {
  io: CliIo;
  deps: CliDeps;
  now: Date;
  dir: string;
  configPath: string;
  keyDir: string;
}

function makeCtx(io: CliIo, deps: CliDeps, parsed: Parsed): Ctx {
  const cwd = deps.cwd ?? process.cwd();
  return {
    io,
    deps,
    now: (deps.now ?? (() => new Date()))(),
    dir: path.resolve(cwd, parsed.values.get('--dir') ?? '.uninvited'),
    configPath: path.resolve(cwd, parsed.values.get('--config') ?? 'uninvited.config.json'),
    keyDir: parsed.values.get('--key-dir') ?? deps.keyDir ?? defaultKeyDir(),
  };
}

async function getAuthority(ctx: Ctx): Promise<Authority> {
  try {
    return ctx.deps.authority ?? (await createAuthority({ now: () => ctx.now }));
  } catch (e) {
    if (e instanceof LoaderError) throw new TaskFailure('cannot load the Biscuit library');
    throw e;
  }
}

async function openRevocations(ctx: Ctx) {
  try {
    const config = await loadConfig(ctx.configPath);
    return createFileRevocationStore(config.revocationDir ?? path.resolve(config.baseDir, '.uninvited'));
  } catch {
    throw new BadInput('cannot load the gateway config (use --config <path>)');
  }
}

/**
 * Revokes the token in `<dir>/task-token` (its last block id) and deletes the file. If verification
 * keys are unavailable, leave the token in place for a retry.
 */
async function endToken(ctx: Ctx): Promise<'absent' | 'revoked' | 'discarded'> {
  const file = path.join(ctx.dir, TOKEN_FILE);
  let text: string;
  try {
    if ((await stat(file)).size > TOKEN_FILE_MAX) throw new TaskFailure('the task token file is too large');
    text = (await readFile(file, 'utf8')).trim();
  } catch (e) {
    if (e instanceof TaskFailure) throw e;
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
    throw new TaskFailure('cannot read the task token file');
  }
  let id: string | undefined;
  if (text !== '') {
    const authority = await getAuthority(ctx);
    try {
      const publicKey = await loadRootPublicKey(authority.biscuit, ctx.keyDir);
      id = authority.parse(text, publicKey).revocationId;
    } catch (e) {
      if (e instanceof KeyStoreError) throw new TaskFailure(`key store error: ${e.code}`);
      id = undefined;
    }
  }
  const revocationId = id !== undefined && REVOCATION_ID_RE.test(id) ? id : undefined;
  if (revocationId !== undefined) {
    const store = await openRevocations(ctx);
    try {
      await store.revoke(revocationId);
    } catch {
      throw new TaskFailure('cannot write the revocation file');
    }
  }
  try {
    await rm(file, { force: true });
  } catch {
    throw new TaskFailure('cannot delete the task token file');
  }
  return revocationId === undefined ? 'discarded' : 'revoked';
}

async function taskScopeCommand(parsed: Parsed, io: CliIo): Promise<0 | 1> {
  if (parsed.positional.length !== 2) throw new BadInput(TASK_USAGE);
  const [tasksPath, taskId] = parsed.positional as [string, string];
  const text = await readTasksText(tasksPath);
  if (extractTaskBlock(text, taskId) === undefined) throw new BadInput('unknown task id');
  const scope = deriveTaskScope(text, taskId);
  if (parsed.bools.has('--json')) {
    io.stdout(`${JSON.stringify({ taskId, ...scope })}\n`);
  } else {
    const lines = [`task ${taskId} source=${scope.source} prefixes=${scope.prefixes.length}${scope.truncated ? ' (truncated)' : ''}`];
    for (const p of scope.prefixes) lines.push(`  allow ${p}`);
    for (const r of scope.rejected) lines.push(`  rejected ${JSON.stringify(r.text)} ${r.reason}`);
    io.stdout(`${lines.join('\n')}\n`);
  }
  return scope.prefixes.length > 0 ? 0 : 1;
}

async function taskStartCommand(parsed: Parsed, io: CliIo, deps: CliDeps): Promise<0 | 1> {
  if (parsed.bools.has('--unlocated')) {
    if (parsed.positional.length !== 0 || parsed.bools.has('--workspace-wide')) throw new BadInput(TASK_USAGE);
    const ctx = makeCtx(io, deps, parsed);
    try {
      await endToken(ctx);
    } catch {
      await writeState(ctx.dir, { version: 1, status: 'error', message: 'could not revoke the previous task invitation' });
      throw new TaskFailure('could not revoke the previous task invitation');
    }
    await writeState(ctx.dir, {
      version: 1,
      status: 'unlocated',
      message: 'the running task could not be identified; writes are blocked',
    });
    io.stdout('task not located: state unlocated, writes are blocked\n');
    return 0;
  }
  if (parsed.positional.length !== 2) throw new BadInput(TASK_USAGE);
  const [tasksPath, taskId] = parsed.positional as [string, string];
  const ctx = makeCtx(io, deps, parsed);

  // Validate everything before touching keys, tokens, or state.
  const expiresAt = parseExpires(parsed.values.get('--expires') ?? DEFAULT_EXPIRES, ctx.now);
  if (expiresAt.getTime() - ctx.now.getTime() > MAX_EXPIRES_MS) throw new BadInput('--expires must be at most 4h');
  const maxCallsFlag = parsed.values.get('--max-calls');
  const maxCalls = maxCallsFlag === undefined ? DEFAULT_MAX_CALLS : parseMaxCalls(maxCallsFlag);
  if (maxCalls > MAX_MAX_CALLS) throw new BadInput(`--max-calls must be at most ${MAX_MAX_CALLS}`);
  const text = await readTasksText(tasksPath);
  if (extractTaskBlock(text, taskId) === undefined) throw new BadInput('unknown task id');
  const scope = deriveTaskScope(text, taskId);
  const wide = parsed.bools.has('--workspace-wide');
  const prefixes = wide ? ['/'] : scope.prefixes;

  try {
    await endToken(ctx);
    if (prefixes.length === 0) {
      await writeState(ctx.dir, {
        version: 1,
        status: 'empty',
        taskId,
        message: 'the task text names no usable path; name one under _Files:_ or in backticks, or use --workspace-wide',
      });
      io.stdout(
        `task ${taskId}: empty scope, no invitation minted\n` +
          '  name a path in the task text (an item under _Files:_ or in backticks) and restart the task,\n' +
          '  or run: uninvited task-start <tasks.md> <taskId> --workspace-wide\n',
      );
      for (const r of scope.rejected) io.stdout(`  rejected ${JSON.stringify(r.text)} ${r.reason}\n`);
      return 1;
    }
    const authority = await getAuthority(ctx);
    const { privateKey } = await loadOrCreateRootKey(authority.biscuit, ctx.keyDir);
    const token = buildInvitation(
      authority,
      privateKey,
      { tools: ['kiro__write'], resourcePrefixes: prefixes, expiresAt },
      { maxCalls },
    );
    const contents = `${authority.serialize(token)}\n`;
    if (Buffer.byteLength(contents, 'utf8') > TOKEN_FILE_MAX) throw new TaskFailure('the task invitation is too large; choose a smaller scope');
    await mkdir(ctx.dir, { recursive: true });
    await writeOwnerOnly(path.join(ctx.dir, TOKEN_FILE), contents);
    await writeState(ctx.dir, { version: 1, status: 'active', taskId, prefixes, expiresAt: expiresAt.toISOString() });
  } catch (e) {
    if (e instanceof BadInput) throw e;
    // Best effort: a failed start must leave the guard blocking, not on a stale state.
    await writeState(ctx.dir, { version: 1, status: 'error', taskId, message: 'task start failed' }).catch(() => undefined);
    if (e instanceof TaskFailure) throw e;
    if (e instanceof KeyStoreError) throw new TaskFailure(`key store error: ${e.code}`);
    if (e instanceof InvitationError) throw new BadInput(`invalid input: ${e.code}`);
    throw e;
  }
  const lines = [
    `task ${taskId}: invitation minted for kiro__write${wide ? ' (workspace-wide override)' : ''}`,
    ...prefixes.map((p) => `  allow ${p}`),
    `  expires ${expiresAt.toISOString()} max-calls ${maxCalls}`,
  ];
  if (scope.truncated && !wide) lines.push(`  scope truncated to ${MAX_RESOURCE_PREFIXES} prefixes`);
  io.stdout(`${lines.join('\n')}\n`);
  return 0;
}

async function taskEndCommand(parsed: Parsed, io: CliIo, deps: CliDeps): Promise<0> {
  if (parsed.positional.length !== 0) throw new BadInput(TASK_USAGE);
  const ctx = makeCtx(io, deps, parsed);
  try {
    const outcome = await endToken(ctx);
    const status = await readStateStatus(ctx.dir);
    if (status !== undefined) await writeState(ctx.dir, { version: 1, status: 'ended' });
    const messages = {
      revoked: 'task ended, invitation revoked\n',
      discarded: 'task ended, unusable invitation removed\n',
      absent: 'no active task\n',
    };
    io.stdout(messages[outcome]);
  } catch (e) {
    if (e instanceof KeyStoreError) throw new TaskFailure(`key store error: ${e.code}`);
    throw e;
  }
  return 0;
}

export async function runTask(argv: readonly string[], io: CliIo, deps: CliDeps = {}): Promise<0 | 1 | 2 | 3> {
  try {
    const [command, ...rest] = argv as [string, ...string[]];
    const parsed = parseArgs(command, rest);
    if (command === 'task-scope') return await taskScopeCommand(parsed, io);
    if (command === 'task-start') return await taskStartCommand(parsed, io, deps);
    if (command === 'task-end') return await taskEndCommand(parsed, io, deps);
    throw new BadInput(TASK_USAGE);
  } catch (e) {
    // Messages are fixed text or error codes, never token or key text.
    io.stderr(`${e instanceof BadInput || e instanceof TaskFailure ? e.message : 'internal error'}\n`);
    return e instanceof TaskFailure ? 3 : 2;
  }
}
