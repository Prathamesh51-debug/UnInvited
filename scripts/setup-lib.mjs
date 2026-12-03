// Library for scripts/setup.mjs (the entry point is a separate task). Node built-ins only.
// Drives the gateway CLI as child commands through an injectable runner, so tests spawn nothing.
// Never writes under .kiro/settings/ and never prints the invitation text.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const MIN_NODE_MAJOR = 24;
const MIN_NODE_RELEASE = [MIN_NODE_MAJOR, 11, 1];
export const DEFAULT_CONFIG = 'uninvited.config.json';
export const TOKEN_FILE = path.join('.uninvited', 'demo-invitation.txt');
export const EXIT = { ok: 0, commandFailed: 1, badInput: 2, fileSystem: 3 };

const CLI = 'node packages/gateway/bin/uninvited.mjs';
const BASE_ENV = { COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', NO_COLOR: '1' };
// Paths and names are interpolated into command strings, so only this character set is accepted.
const SAFE_PATH = /^(?!-)[A-Za-z0-9_.:\\/-]+$/;
const SAFE_NAME = /^[A-Za-z0-9_.-]+$/;
const SESSION = /^[A-Za-z0-9_-]{8,64}$/;
const DEMO_PREFIX = '/case/42/';
const DEMO_EXPIRES = '1h';
const USAGE = 'usage: node scripts/setup.mjs [--config <path>] [--key-dir <path>] [--session <id>]';

/** @param {string} versionString e.g. process.version ("v24.11.1") @param {number} minMajor */
export function checkNodeVersion(versionString, minMajor, minMinor = 0, minPatch = 0) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(versionString));
  if (m === null) return { ok: false, detail: 'cannot read the Node version' };
  const [major, minor, patch] = m.slice(1).map(Number);
  const found = `${major}.${minor}.${patch}`;
  if (major < minMajor || (major === minMajor && (minor < minMinor || (minor === minMinor && patch < minPatch)))) {
    return { ok: false, detail: `Node ${minMajor}.${minMinor}.${minPatch} or later is required (found ${found})` };
  }
  return { ok: true, detail: `Node ${found}` };
}

/** @param {string[]} argv */
export function parseArgs(argv) {
  if (!Array.isArray(argv)) return { ok: false, message: 'arguments must be an array' };
  let config = DEFAULT_CONFIG;
  let keyDir;
  let session;
  const seen = new Set();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg !== '--config' && arg !== '--key-dir' && arg !== '--session') return { ok: false, message: `unknown argument. ${USAGE}` };
    if (seen.has(arg)) return { ok: false, message: `${arg} given twice` };
    seen.add(arg);
    const value = argv[i + 1];
    if (typeof value !== 'string' || value === '' || value.startsWith('--')) {
      return { ok: false, message: `${arg} needs ${arg === '--session' ? 'an id' : 'a path'}` };
    }
    if (arg === '--session') {
      if (!SESSION.test(value)) return { ok: false, message: '--session needs an id of 8–64 letters, digits, underscores or hyphens' };
      session = value;
      i++;
      continue;
    }
    if (!SAFE_PATH.test(value)) {
      return { ok: false, message: `${arg} accepts only letters, digits, and . _ - : / \\ (no spaces)` };
    }
    i++;
    if (arg === '--config') config = value;
    else keyDir = value;
  }
  return { ok: true, options: { configPath: config, ...(keyDir === undefined ? {} : { keyDir }), ...(session === undefined ? {} : { session }) } };
}

const step = (name, command) => ({ name, command, env: { ...BASE_ENV } });

/** Steps before the config is read: install, build, and `init` only when the config is missing. */
export function planPrepareSteps(options, configExists) {
  const keep = [step('install', 'pnpm install --frozen-lockfile'), step('build', 'pnpm -r build')];
  if (!configExists) keep.push(step('init', `${CLI} init --config ${options.configPath}`));
  return keep;
}

/** Approve every alias (always, even on a re-run) and mint one invitation. */
export function planServerSteps(options, aliases, tools) {
  const keyFlag = options.keyDir === undefined ? '' : ` --key-dir ${options.keyDir}`;
  const sessionFlag = options.session === undefined ? '' : ` --session ${options.session}`;
  const steps = aliases.map((alias) => step(`approve ${alias}`, `${CLI} approve ${alias} --config ${options.configPath}`));
  steps.push(
    step('invite', `${CLI} invite --tools ${tools.join(',')} --prefix ${DEMO_PREFIX} --expires ${DEMO_EXPIRES}${keyFlag}${sessionFlag}`),
  );
  return steps;
}

/** Aliases and mapped tool names (`alias__tool`) from the parsed config; null if it is unusable. */
export function readServerPlan(configText) {
  let config;
  try {
    config = JSON.parse(configText);
  } catch {
    return null;
  }
  if (config === null || typeof config !== 'object' || !Array.isArray(config.servers)) return null;
  const aliases = [];
  for (const s of config.servers) {
    if (s === null || typeof s !== 'object' || typeof s.alias !== 'string' || !SAFE_NAME.test(s.alias)) return null;
    if (!aliases.includes(s.alias)) aliases.push(s.alias);
  }
  const resources = config.resources !== null && typeof config.resources === 'object' ? config.resources : {};
  const tools = [];
  for (const alias of aliases) {
    const mapped = Object.hasOwn(resources, alias) && resources[alias] !== null && typeof resources[alias] === 'object' ? resources[alias] : {};
    for (const tool of Object.keys(mapped)) {
      if (!SAFE_NAME.test(tool)) return null;
      tools.push(`${alias}__${tool}`);
    }
  }
  if (aliases.length === 0 || tools.length === 0) return null;
  return { aliases, tools };
}

/**
 * Default loader for the pin helper. Setup builds the gateway first, so the built module exists by the
 * time this runs; tests inject a helper instead and need no build. Returns null if it cannot load.
 */
export async function loadPinDefaults(cwd) {
  try {
    return await import(pathToFileURL(path.resolve(cwd, 'packages/gateway/dist/pin-defaults.js')).href);
  } catch {
    return null;
  }
}

/**
 * Advisory lines for stderr (never change the exit code, never edit the config): a Pin_Warning for each
 * unpinned npx-style server, and the reason code when a local `node` entry without `identityDir` has no
 * suggestion. Only alias, package name, and reason codes appear; no env or argument values.
 */
export async function pinNotes(configText, baseDir, helper) {
  let config;
  try {
    config = JSON.parse(configText);
  } catch {
    return [];
  }
  if (config === null || typeof config !== 'object' || !Array.isArray(config.servers)) return [];
  const lines = [];
  for (const server of config.servers) {
    if (server === null || typeof server !== 'object' || typeof server.alias !== 'string') continue;
    try {
      const w = helper.npxPinWarning(server);
      if (w !== undefined) lines.push(`warning: server "${w.alias}" runs ${w.pkg} without an exact version; pin it as ${w.suggestion}`);
      if (server.transport === 'stdio' && server.identityDir === undefined && /^node(\.exe)?$/i.test(path.basename(String(server.command)))) {
        const s = await helper.suggestIdentityDir(server, baseDir);
        if (!s.ok) lines.push(`no identityDir suggestion for "${server.alias}" (${s.reason})`);
        else lines.push(`server "${server.alias}" has no identityDir; suggested: ${s.dir}`);
      }
    } catch {
      // A helper failure must not stop setup.
    }
  }
  return lines;
}

/** The mcp.json entry to paste by hand. The token is referenced by file path, never inlined. */
export function mcpEntryText(o) {
  const fwd = (p) => p.replace(/\\/g, '/');
  const entry = {
    mcpServers: {
      uninvited: {
        command: 'node',
        args: [fwd(o.binPath), 'serve', '--config', fwd(o.configPath), ...(o.keyDir === undefined ? [] : ['--key-dir', fwd(o.keyDir)])],
        env: {
          UNINVITED_TOKEN: `<paste the contents of ${fwd(o.tokenPath)}>`,
          ...(o.session === undefined ? {} : { UNINVITED_SESSION: o.session }),
        },
      },
    },
  };
  return `${JSON.stringify(entry, null, 2)}\n`;
}

function exec(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(String(stdout))));
  });
}

/** Default Windows ACL tightening, as keystore.ts does: current user only, no inheritance. */
export async function restrictWindowsPath(target, isDir) {
  const user = (await exec('whoami', [])).trim();
  if (user === '') throw new Error('empty user');
  await exec('icacls', [target, '/inheritance:r', '/grant:r', `${user}:${isDir ? '(OI)(CI)F' : 'F'}`]);
}

async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch (e) {
    if (e && e.code === 'ENOENT') return false;
    throw e;
  }
}

/**
 * Owner-only token file: directory 0700 and file 0600 on POSIX; ACL limited to the current user
 * on Windows. The previous invitation stays in place until the replacement has been secured.
 */
export async function writeOwnerOnly(filePath, text, o = {}) {
  const platform = o.platform ?? process.platform;
  const restrict = o.restrict ?? restrictWindowsPath;
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(dir)).isDirectory()) throw new Error('invitation directory is not a regular directory');
  if (platform === 'win32') await restrict(dir, true);
  else await chmod(dir, 0o700);
  const pending = path.join(dir, `.setup-invitation-${randomUUID()}`);
  try {
    await writeFile(pending, `${text}\n`, { mode: 0o600, flag: 'wx' });
    if (platform === 'win32') await restrict(pending, false);
    await rename(pending, filePath);
  } finally {
    await rm(pending, { force: true });
  }
}

/**
 * @param {{ runner: (command: string, o: { cwd: string, env: Record<string,string> }) => Promise<{ code: number, stdout?: string }>,
 *   cwd: string, configPath?: string, keyDir?: string, session?: string, io: { stdout: (s: string) => void, stderr: (s: string) => void },
 *   pinDefaults?: { npxPinWarning: Function, suggestIdentityDir: Function } | null,
 *   nodeVersion?: string, restrict?: typeof restrictWindowsPath, platform?: string }} opts
 * @returns {Promise<0 | 1 | 2 | 3>} 0 success, 1 a command failed, 2 bad Node version or arguments, 3 a file-system error
 */
export async function setup(opts) {
  const { runner, cwd, io } = opts;
  const configPath = opts.configPath ?? DEFAULT_CONFIG;
  for (const value of [configPath, opts.keyDir]) {
    if (value !== undefined && !SAFE_PATH.test(value)) {
      io.stderr(`setup: unsupported path. ${USAGE}\n`);
      return EXIT.badInput;
    }
  }
  if (opts.session !== undefined && !SESSION.test(opts.session)) {
    io.stderr('setup: invalid session id\n');
    return EXIT.badInput;
  }
  const options = { configPath, keyDir: opts.keyDir, session: opts.session };

  const node = checkNodeVersion(opts.nodeVersion ?? process.version, ...MIN_NODE_RELEASE);
  if (!node.ok) {
    io.stderr(`setup: ${node.detail}\n`);
    return EXIT.badInput;
  }

  const absConfig = path.resolve(cwd, configPath);
  let configExists;
  try {
    configExists = await exists(absConfig);
  } catch {
    io.stderr(`setup: cannot read ${configPath}\n`);
    return EXIT.fileSystem;
  }

  const run = async (s) => {
    io.stdout(`setup: ${s.name}\n`);
    let r;
    try {
      r = await runner(s.command, { cwd, env: s.env });
    } catch {
      r = { code: 1 };
    }
    if (r.code !== 0) {
      io.stderr(`setup: "${s.command}" failed (exit ${r.code})\n`);
      // The design's exit-code table maps every spawned-command failure to 1; the code is in stderr.
      return { ok: false, code: EXIT.commandFailed };
    }
    return { ok: true, stdout: r.stdout ?? '' };
  };

  for (const s of planPrepareSteps(options, configExists)) {
    const r = await run(s);
    if (!r.ok) return r.code;
  }

  let plan;
  try {
    plan = readServerPlan(await readFile(absConfig, 'utf8'));
  } catch {
    io.stderr(`setup: cannot read ${configPath}\n`);
    return EXIT.fileSystem;
  }
  if (plan === null) {
    io.stderr(`setup: ${configPath} has no usable servers and mapped tools\n`);
    return EXIT.fileSystem;
  }

  try {
    const helper = opts.pinDefaults ?? (await loadPinDefaults(cwd));
    if (helper !== null && helper !== undefined) {
      const text = await readFile(absConfig, 'utf8');
      for (const line of await pinNotes(text, path.dirname(absConfig), helper)) io.stderr(`setup: ${line}\n`);
    }
  } catch {
    // Advisory only.
  }

  let token = '';
  for (const s of planServerSteps(options, plan.aliases, plan.tools)) {
    const r = await run(s);
    if (!r.ok) return r.code;
    if (s.name === 'invite') token = r.stdout.trim();
  }
  if (token === '' || /\s/.test(token)) {
    io.stderr('setup: the invite command printed no usable invitation\n');
    return EXIT.commandFailed;
  }

  const tokenPath = path.resolve(cwd, TOKEN_FILE);
  try {
    await writeOwnerOnly(tokenPath, token, { restrict: opts.restrict, platform: opts.platform });
  } catch {
    io.stderr(`setup: cannot write the invitation file ${TOKEN_FILE} with owner-only access\n`);
    return EXIT.fileSystem;
  }

  io.stderr(
    `setup: done. Paste this into .kiro/settings/mcp.json by hand (setup never writes it).\n` +
      `The invitation is in ${TOKEN_FILE}; it is not printed here.\n`,
  );
  io.stdout(mcpEntryText({
    binPath: path.resolve(cwd, 'packages/gateway/bin/uninvited.mjs'),
    configPath: absConfig,
    tokenPath,
    keyDir: opts.keyDir === undefined ? undefined : path.resolve(cwd, opts.keyDir),
    session: opts.session,
  }));
  return EXIT.ok;
}
