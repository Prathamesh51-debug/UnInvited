/**
 * `uninvited fingerprint <file> [<file2>]`
 *
 * Exit codes:
 *   0  one file (prints its fingerprint), or two files with the same fingerprint
 *   1  two files with different fingerprints (prints both and one line per changed field)
 *   2  bad input: unknown command, wrong argument count, unreadable file, file over
 *      1 MiB, invalid JSON, or not an object with a string `name` and an object
 *      `inputSchema`. Nothing goes to stdout; one message goes to stderr.
 *
 * `uninvited approve <alias> [tool]`, `diff <alias> [tool]`, `status`, each with `[--config <path>]`:
 *   0  approve done; diff with no differences; status with everything approved
 *   1  diff with differences; status with anything not approved
 *   2  bad input: unknown command, alias, or tool; bad config; corrupt lock; `approve <alias> <tool>`
 *      on an unapproved identity; identity cannot be computed. Nothing on stdout, one stderr line.
 *   3  upstream cannot connect or list. The lock is not written.
 *   approve and diff print scanner findings as `! <tool> <severity> <rule> <field>: <excerpt>`. approve refuses
 *   (exit 2, findings and a fixed message on stderr) a tool with a high-severity finding unless `--accept-risk`.
 *   diff --ci adds a "Risk findings" table; findings never change its exit code.
 * `uninvited invite|narrow|check ...`, each with `[--key-dir <path>]` (default `~/.uninvited`):
 *   invite --tools a__x,b__y --prefix /p/ [--prefix ...] --expires 1h [--session ID] [--fingerprint a__x=sha256:...]
 *     prints the token and a newline on stdout (nothing else). Loads or creates the root key.
 *   narrow <token> [--tools ...] [--prefix ...] [--expires 30m] [--session ID] [--fingerprint ...] [--delegated-to L]
 *     needs root.pub; prints the narrowed token. At least one restriction option.
 *   check <token> <alias__tool> <path> [--session ID] [--fingerprint sha256:...]
 *     prints `ALLOW blocks=<n>` or `DENY <reason> blocks=<n>`; needs root.pub.
 *   0  success or ALLOW   1  DENY (check)
 *   2  bad arguments, invalid input, or unparsable token. Nothing on stdout, one stderr line.
 *   3  key store error, Biscuit cannot load, or missing root key.
 * `uninvited init [--config <path>] [--force]`
 *   writes a starter config (never overwrites without --force) and prints the mcp.json entry as JSON
 *   on stdout; explanations go to stderr. 0 success, 2 bad option or existing file. No keys, no .kiro/settings.
 *   check ... [--config <path>]   also denies (`DENY revoked blocks=<n>`) a token with a revoked block.
 * `uninvited revoke <token|revocation-id> [--key-dir <path>] [--config <path>]`
 *   A bare id is 128 lowercase hex characters. A token revokes its LAST block id: that token and
 *   its descendants stop working; its parent and siblings are unaffected. Appends to
 *   `<revocationDir>/revoked.txt` from the config (default `uninvited.config.json`); a running
 *   gateway re-reads the file on every call, so no restart is needed. Prints `revoked <id>`, never
 *   the token. 0 done, 2 bad input or config, 3 key store or file write error.
 * Messages never contain token or key text.
 * Upstreams start only when needed (`diff` and `status` never start a server whose identity is not
 * approved and equal) and are closed before returning.
 */
import { appendFile, readFile, stat } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/client';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatPinWarning, runInit } from './init.js';
import { npxPinWarning } from './pin-defaults.js';
import { runTask } from './task-token.js';
import {
  SpecInputError as BadInput,
  buildInvitation,
  parseArgConstraints,
  parseExpires,
  parseFingerprintPairs,
  parseMaxCalls,
  parseNameValue,
  parseWindow,
} from './invitation-spec.js';
import { canonicalize, diffTools, fingerprintTool, scanTool } from '@uninvited/core';
import type { ToolDefinition } from '@uninvited/core';
import { loadConfig } from './config.js';
import type { GatewayConfig } from './config.js';
import { readLock, writeLockAtomic } from './lockfile.js';
import type { LockFile } from './lockfile.js';
import { approveServer, evaluateIdentity, evaluateTool } from './pins.js';
import { defaultConnector, listAllTools, resolveIdentity } from './upstream.js';
import type { UpstreamConnector, UpstreamServer } from './upstream.js';
import {
  InvitationError,
  KeyStoreError,
  LoaderError,
  createAuthority,
  defaultKeyDir,
  loadOrCreateRootKey,
  loadRootPublicKey,
} from '@uninvited/authority';
import type { ArgConstraint, Authority } from '@uninvited/authority';
import { createFileRevocationStore } from './revocation-store.js';
import type { RevocationStore } from './revocation-store.js';
import { createFileUsageStore } from './usage-store.js';
import type { UsageStore } from './usage-store.js';
import { spendBudgets } from './authority-check.js';

export interface CliIo {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
}

const MAX_BYTES = 1024 * 1024;
const MAX_VALUE_CHARS = 200;
const USAGE = 'usage: uninvited fingerprint <file> [<file2>] | init [--config <path>] [--force]';


function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function loadTool(path: string): Promise<ToolDefinition> {
  let size: number;
  try {
    size = (await stat(path)).size;
  } catch {
    throw new BadInput(`cannot read file: ${path}`);
  }
  if (size > MAX_BYTES) throw new BadInput(`file is larger than 1 MiB: ${path}`);
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    throw new BadInput(`cannot read file: ${path}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new BadInput(`invalid JSON: ${path}`);
  }
  if (!isObject(parsed) || typeof parsed['name'] !== 'string' || !isObject(parsed['inputSchema'])) {
    throw new BadInput(`not a tool definition (needs string name and object inputSchema): ${path}`);
  }
  return parsed as ToolDefinition;
}

function show(value: unknown): string {
  if (value === undefined) return '(absent)';
  let text: string;
  try {
    text = canonicalize(value);
  } catch {
    text = '(unprintable)';
  }
  return text.length > MAX_VALUE_CHARS ? `${text.slice(0, MAX_VALUE_CHARS)}...` : text;
}

async function runFingerprint(argv: readonly string[], io: CliIo): Promise<0 | 1 | 2> {
  const [command, ...files] = argv;
  if (command !== 'fingerprint' || files.length < 1 || files.length > 2) {
    io.stderr(`${USAGE}\n`);
    return 2;
  }
  try {
    const [pathA, pathB] = files as [string, string?];
    const a = await loadTool(pathA);
    const b = pathB === undefined ? undefined : await loadTool(pathB);
    const fpA = fingerprintTool(a);
    if (b === undefined) {
      io.stdout(`${fpA}\n`);
      return 0;
    }
    const fpB = fingerprintTool(b);
    if (fpA === fpB) {
      io.stdout(`same ${fpA}\n`);
      return 0;
    }
    const lines: string[] = [fpA, fpB];
    for (const c of diffTools(a, b)) {
      lines.push(`~ ${c.field}: ${show(c.before)} -> ${show(c.after)}`);
    }
    io.stdout(`${lines.join('\n')}\n`);
    return 1;
  } catch (e) {
    io.stderr(`${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
}

export interface CliDeps {
  connector?: UpstreamConnector;
  cwd?: string;
  now?: () => Date;
  /** Root key directory for invite, narrow, check. Default `defaultKeyDir()`; tests pass a temp directory. */
  keyDir?: string;
  /** Authority instance for invite, narrow, check. Default `createAuthority({ now })`. */
  authority?: Authority;
  /** Environment for `diff --ci` (GITHUB_STEP_SUMMARY). Default `process.env`. */
  env?: NodeJS.ProcessEnv;
}

class UpstreamFailure extends Error {}

const PINNING_USAGE = 'usage: uninvited <fingerprint <file> [<file2>] | approve <alias> [tool] | diff <alias> [tool] | status> [--config <path>]';

async function fetchTools(connector: UpstreamConnector, server: UpstreamServer, baseDir: string): Promise<ToolDefinition[]> {
  const client = new Client({ name: 'uninvited-cli', version: '0' });
  try {
    await client.connect(await connector(server, baseDir));
    return await listAllTools(client);
  } catch (e) {
    throw new UpstreamFailure(`cannot list tools of "${server.alias}": ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    try {
      await client.close();
    } catch {
      // already closed
    }
  }
}

function changeLines(before: ToolDefinition, after: ToolDefinition): string[] {
  return diffTools(before, after).map((c) => `~ ${c.field}: ${show(c.before)} -> ${show(c.after)}`);
}

const RISK_REFUSAL = 'refusing to approve: a tool has a high-severity risk finding; review it, then re-run with --accept-risk to approve anyway';

/** One line per scanner finding. Excerpts and fields are already escaped by the scanner. */
function riskLines(t: ToolDefinition): string[] {
  return scanTool(t).findings.map((f) => `! ${t.name} ${f.severity} ${f.rule} ${f.field}: ${f.excerpt}`);
}

const mdCell = (s: string): string => s.replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|').replace(/`/g, "'");
const mdCode = (s: string): string => `\`${mdCell(s)}\``;

/** Markdown table of every scanner finding for these tools, or '' when there are none. */
function riskSection(tools: readonly ToolDefinition[]): string {
  const rows: string[] = [];
  for (const t of tools) {
    for (const f of scanTool(t).findings) {
      rows.push(`| ${mdCode(t.name)} | ${f.severity} | ${mdCode(f.rule)} | ${mdCode(f.field)} | ${mdCode(f.excerpt)} |`);
    }
  }
  if (rows.length === 0) return '';
  return ['**Risk findings**\n', '| Tool | Severity | Rule | Field | Excerpt |', '|---|---|---|---|---|', ...rows, ''].join('\n');
}

/**
 * `diff --ci`: compares every configured server with the lock. Exit 1 iff a tool is added (or still
 * unapproved), removed, changed, an identity is not approved, or a server cannot be reached. Never
 * writes the lock. Unavailable sections carry the reason code only, never error text.
 */
export async function runDiffCi(
  config: GatewayConfig,
  lock: LockFile,
  connector: UpstreamConnector,
): Promise<{ exitCode: 0 | 1; markdown: string }> {
  const sections: string[] = [];
  let anyChange = false;
  for (const server of config.servers) {
    const entry = lock.servers[server.alias];
    const head = `### ${mdCode(server.alias)}\n`;
    let idOut: Awaited<ReturnType<typeof resolveIdentity>>;
    try {
      idOut = await resolveIdentity(server, config.baseDir, connector);
    } catch {
      idOut = { ok: false, reason: 'upstream_unavailable', detail: '' } as typeof idOut;
    }
    if (!idOut.ok) {
      anyChange = true;
      sections.push(`${head}Could not verify this server (${mdCode(idOut.reason)}). Treated as changed.\n`);
      continue;
    }
    const idEval = evaluateIdentity(entry?.identity, idOut.id);
    if (idEval.state !== 'approved') {
      anyChange = true;
      sections.push(`${head}Server identity is **${idEval.state}** (${mdCode(idEval.reasons.join(', '))}). Not who you invited.\n`);
      continue;
    }
    let tools: ToolDefinition[];
    try {
      tools = await fetchTools(connector, server, config.baseDir);
    } catch {
      anyChange = true;
      sections.push(`${head}Could not list tools (${mdCode('upstream_unavailable')}). Treated as changed.\n`);
      continue;
    }
    const added: ToolDefinition[] = [];
    const changed: { tool: ToolDefinition; diff: { field: string; before: unknown; after: unknown }[] }[] = [];
    for (const t of tools) {
      const pin = entry?.tools[t.name];
      const ev = evaluateTool(true, pin, t);
      if (ev.state === 'approved') continue;
      if (pin === undefined || pin.state === 'pending') added.push(t);
      else changed.push({ tool: t, diff: ev.diff ?? [] });
    }
    const live = new Set(tools.map((t) => t.name));
    const removed = Object.entries(entry?.tools ?? {})
      .filter(([name, pin]) => !live.has(name) && pin.state !== 'pending')
      .map(([name]) => name);
    // Findings are informational: they never change the exit code the identity and fingerprint checks set.
    const risk = riskSection(tools);
    if (added.length + changed.length + removed.length === 0) {
      sections.push(`${head}No differences (${tools.length} tools).\n${risk}`);
      continue;
    }
    anyChange = true;
    const out = [head];
    if (added.length > 0) {
      out.push('**Added (unapproved)**\n', '| Tool | Fingerprint |', '|---|---|');
      for (const t of added) out.push(`| ${mdCode(t.name)} | ${mdCode(fingerprintTool(t))} |`);
      out.push('');
    }
    if (changed.length > 0) {
      out.push('**Changed**\n', '| Tool | Field | Before | After |', '|---|---|---|---|');
      for (const { tool: t, diff } of changed) {
        if (diff.length === 0) out.push(`| ${mdCode(t.name)} | (fingerprint) | | |`);
        for (const c of diff) out.push(`| ${mdCode(t.name)} | ${mdCode(c.field)} | ${mdCode(show(c.before))} | ${mdCode(show(c.after))} |`);
      }
      out.push('');
    }
    if (removed.length > 0) {
      out.push('**Removed**\n', '| Tool |', '|---|');
      for (const n of removed) out.push(`| ${mdCode(n)} |`);
      out.push('');
    }
    if (risk !== '') out.push(risk);
    sections.push(out.join('\n'));
  }
  const title = anyChange ? 'UnInvited change watch: changes found' : 'UnInvited change watch: no changes';
  return { exitCode: anyChange ? 1 : 0, markdown: `## ${title}\n\n${sections.join('\n')}\n` };
}

async function runPinning(argv: readonly string[], io: CliIo, deps: CliDeps): Promise<0 | 1 | 2 | 3> {
  const args: string[] = [];
  let configArg = 'uninvited.config.json';
  let ci = false;
  let acceptRisk = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--accept-risk') {
      if (acceptRisk) throw new BadInput('--accept-risk given twice');
      acceptRisk = true;
    } else if (a === '--config') {
      const v = argv[++i];
      if (v === undefined) throw new BadInput('--config needs a path');
      configArg = v;
    } else if (a === '--ci') {
      if (ci) throw new BadInput('--ci given twice');
      ci = true;
    } else if (a.startsWith('--')) throw new BadInput(`unknown option: ${a}`);
    else args.push(a);
  }
  if (ci) {
    if (args.length !== 1 || args[0] !== 'diff') throw new BadInput('usage: uninvited diff --ci [--config <path>]');
    const cwd = deps.cwd ?? process.cwd();
    const config = await loadConfig(path.resolve(cwd, configArg));
    const lock = await readLock(config.lockfile);
    const result = await runDiffCi(config, lock, deps.connector ?? defaultConnector);
    io.stdout(result.markdown);
    const summary = (deps.env ?? process.env)['GITHUB_STEP_SUMMARY'];
    if (summary !== undefined && summary !== '') {
      try {
        await appendFile(summary, result.markdown);
      } catch {
        io.stderr('cannot write GITHUB_STEP_SUMMARY\n');
      }
    }
    return result.exitCode;
  }
  const [command, alias, tool, ...extra] = args;
  if (acceptRisk && command !== 'approve') throw new BadInput('--accept-risk only applies to approve');
  const max = command === 'status' ? 1 : 3;
  if (args.length > max || extra.length > 0 || (command !== 'status' && alias === undefined)) throw new BadInput(PINNING_USAGE);

  const cwd = deps.cwd ?? process.cwd();
  const connector = deps.connector ?? defaultConnector;
  const config: GatewayConfig = await loadConfig(path.resolve(cwd, configArg));
  const lock = await readLock(config.lockfile);

  if (command === 'status') {
    const lines: string[] = [];
    let allOk = true;
    // Pin_Warnings are advisory: stderr only, no effect on the exit code.
    for (const server of config.servers) {
      const warning = npxPinWarning(server);
      if (warning !== undefined) io.stderr(formatPinWarning(warning));
    }
    for (const server of config.servers) {
      const idOut = await resolveIdentity(server, config.baseDir, connector);
      if (!idOut.ok) throw new BadInput(`cannot compute identity of "${server.alias}": ${idOut.detail}`);
      const entry = lock.servers[server.alias];
      const idEval = evaluateIdentity(entry?.identity, idOut.id);
      lines.push(`${server.alias} ${idEval.state}`);
      let tools: ToolDefinition[] | undefined;
      if (idEval.state === 'approved') tools = await fetchTools(connector, server, config.baseDir);
      else allOk = false;
      if (tools !== undefined) {
        for (const t of tools) {
          const state = evaluateTool(true, entry?.tools[t.name], t).state;
          if (state !== 'approved') allOk = false;
          lines.push(`${server.alias}/${t.name} ${state}`);
        }
      } else {
        for (const [name, pin] of Object.entries(entry?.tools ?? {})) {
          lines.push(`${server.alias}/${name} ${pin.state === 'pending' ? 'pending' : 'quarantined'}`);
        }
      }
    }
    io.stdout(`${lines.join('\n')}\n`);
    return allOk ? 0 : 1;
  }

  if (command !== 'approve' && command !== 'diff') throw new BadInput(PINNING_USAGE);
  const server = config.servers.find((s) => s.alias === alias);
  if (server === undefined) throw new BadInput(`unknown server alias: ${alias}`);
  const entry = lock.servers[server.alias];
  const idOut = await resolveIdentity(server, config.baseDir, connector);
  if (!idOut.ok) throw new BadInput(`cannot compute identity of "${server.alias}": ${idOut.detail}`);
  const idEval = evaluateIdentity(entry?.identity, idOut.id);

  if (command === 'diff') {
    if (idEval.state !== 'approved') {
      io.stdout(`identity: ${idEval.state}\n`);
      return 1;
    }
    const tools = await fetchTools(connector, server, config.baseDir);
    if (tool !== undefined && !tools.some((t) => t.name === tool) && entry?.tools[tool] === undefined) {
      throw new BadInput(`unknown tool: ${alias}/${tool}`);
    }
    const lines: string[] = [];
    for (const t of tools) {
      if (tool !== undefined && t.name !== tool) continue;
      const ev = evaluateTool(true, entry?.tools[t.name], t);
      if (ev.state === 'approved') continue;
      lines.push(`${t.name}: ${ev.state}`);
      for (const c of ev.diff ?? []) lines.push(`~ ${c.field}: ${show(c.before)} -> ${show(c.after)}`);
      lines.push(...riskLines(t));
    }
    if (lines.length === 0) return 0;
    io.stdout(`${lines.join('\n')}\n`);
    return 1;
  }

  // approve
  if (tool !== undefined && idEval.state !== 'approved') {
    throw new BadInput(`identity of "${alias}" is not approved; run: uninvited approve ${alias}`);
  }
  const tools = await fetchTools(connector, server, config.baseDir);
  if (tool !== undefined && !tools.some((t) => t.name === tool)) throw new BadInput(`unknown tool: ${alias}/${tool}`);
  const next = approveServer(lock, server.alias, idOut.id, tools, tool, (deps.now ?? (() => new Date()))());
  const chosen = tools.filter((t) => tool === undefined || t.name === tool);
  // Scan before anything is written: a high-severity finding refuses the whole approval.
  const riskOut: string[] = chosen.flatMap((t) => riskLines(t));
  if (!acceptRisk && chosen.some((t) => scanTool(t).highestSeverity === 'high')) {
    io.stderr(riskOut.length > 0 ? `${riskOut.join('\n')}\n` : '');
    throw new BadInput(RISK_REFUSAL);
  }
  const lines: string[] = [];
  if (tool === undefined) lines.push(`approved ${alias}: identity ${idOut.id} and ${chosen.length} tools`);
  else lines.push(`approved ${alias}/${tool}`);
  for (const t of chosen) {
    lines.push(`  ${t.name} ${next.servers[alias!]!.tools[t.name]!.fingerprint}`);
    const old = entry?.tools[t.name]?.definition;
    if (old !== undefined) for (const l of changeLines(old, t)) lines.push(`  ${l}`);
  }
  lines.push(...riskOut);
  await writeLockAtomic(config.lockfile, next);
  io.stdout(`${lines.join('\n')}\n`);
  return 0;
}


const AUTHORITY_USAGE =
  'usage: uninvited invite --tools a__x,b__y --prefix /p/ [--prefix ...] --expires 1h [--session ID] [--fingerprint a__x=sha256:...]\n' +
  '       uninvited narrow <token> [--tools ...] [--prefix ...] [--expires 30m] [--session ID] [--fingerprint ...] [--delegated-to LABEL]\n' +
  '       invite and narrow also take [--arg name=value]... [--arg-suffix name=suffix]... [--window HH:MM-HH:MM] [--max-calls N | --once]\n' +
  '       uninvited check <token> <tool> <path> [--session ID] [--fingerprint sha256:...] [--arg name=value]... [--config <path>] [--spend]\n' +
  '       uninvited revoke <token|revocation-id> [--config <path>]   (all accept --key-dir <path>)';

const REVOCATION_ID_RE = /^[0-9a-f]{128}$/;

/** Revocation store over the config's `revocationDir`. Fixed error text: never echoes config contents. */
async function openRevocationStore(configFlag: string | undefined, deps: CliDeps): Promise<RevocationStore> {
  const cwd = deps.cwd ?? process.cwd();
  try {
    const config = await loadConfig(path.resolve(cwd, configFlag ?? 'uninvited.config.json'));
    return createFileRevocationStore(config.revocationDir ?? path.resolve(config.baseDir, '.uninvited'));
  } catch {
    throw new BadInput('cannot load the gateway config (use --config <path>)');
  }
}

class KeyFailure extends Error {}

const RULE_FLAGS = ['--arg', '--arg-suffix', '--window', '--max-calls', '--once'] as const;
const FLAGS_BY_COMMAND: Record<string, readonly string[]> = {
  invite: ['--tools', '--prefix', '--expires', '--session', '--fingerprint', '--key-dir', ...RULE_FLAGS],
  narrow: ['--tools', '--prefix', '--expires', '--session', '--fingerprint', '--delegated-to', '--key-dir', ...RULE_FLAGS],
  check: ['--session', '--fingerprint', '--key-dir', '--arg', '--config', '--spend'],
  revoke: ['--key-dir', '--config'],
};
const REPEATABLE = new Set(['--prefix', '--fingerprint', '--arg', '--arg-suffix']);
const BOOLEAN_FLAGS = new Set(['--once', '--spend']);

/** Usage store over the config's `usageDir`. Fixed error text: never echoes config contents. */
async function openUsageStore(configFlag: string, deps: CliDeps): Promise<UsageStore> {
  const cwd = deps.cwd ?? process.cwd();
  try {
    const config = await loadConfig(path.resolve(cwd, configFlag));
    return createFileUsageStore(config.usageDir ?? path.resolve(config.baseDir, '.uninvited/usage'));
  } catch {
    throw new BadInput('cannot load the gateway config (use --config <path>)');
  }
}

/**
 * Revokes a bare 128-hex revocation id, or a token's LAST block id (that token and its descendants;
 * its parent and siblings stay valid). Prints the revoked id, never the token.
 */
async function runRevoke(
  target: string,
  configFlag: string | undefined,
  keyDir: string,
  io: CliIo,
  deps: CliDeps,
): Promise<0 | 1 | 2 | 3> {
  let id: string;
  if (REVOCATION_ID_RE.test(target)) {
    id = target;
  } else {
    if (target.length === 0 || target.length > 16 * 1024) throw new BadInput('revoke needs a token or a 128-character hex revocation id');
    let authority: Authority;
    try {
      authority = deps.authority ?? (await createAuthority({ now: deps.now ?? (() => new Date()) }));
    } catch (e) {
      if (e instanceof LoaderError) throw new KeyFailure('cannot load the Biscuit library');
      throw e;
    }
    try {
      const publicKey = await loadRootPublicKey(authority.biscuit, keyDir);
      id = authority.parse(target, publicKey).revocationId;
    } catch (e) {
      if (e instanceof KeyStoreError) throw new KeyFailure(`key store error: ${e.code}`);
      throw new BadInput('revoke needs a token or a 128-character hex revocation id');
    }
    if (!REVOCATION_ID_RE.test(id)) throw new BadInput('the token has no usable revocation id');
  }
  const store = await openRevocationStore(configFlag, deps);
  try {
    await store.revoke(id);
  } catch {
    throw new KeyFailure('cannot write the revocation file');
  }
  io.stdout(`revoked ${id}\n`);
  return 0;
}

async function runAuthority(argv: readonly string[], io: CliIo, deps: CliDeps): Promise<0 | 1 | 2 | 3> {
  const [command, ...rest] = argv as [string, ...string[]];
  const allowed = FLAGS_BY_COMMAND[command]!;
  const positional: string[] = [];
  const flags = new Map<string, string[]>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a.startsWith('--')) {
      if (!allowed.includes(a)) throw new BadInput(`unknown option: ${a}`);
      const v = BOOLEAN_FLAGS.has(a) ? '' : rest[++i];
      if (v === undefined) throw new BadInput(`${a} needs a value`);
      const list = flags.get(a) ?? [];
      if (list.length > 0 && !REPEATABLE.has(a)) throw new BadInput(`${a} given twice`);
      list.push(v);
      flags.set(a, list);
    } else positional.push(a);
  }
  const one = (name: string): string | undefined => flags.get(name)?.[0];
  const now = (deps.now ?? (() => new Date()))();
  const keyDir = one('--key-dir') ?? deps.keyDir ?? defaultKeyDir();

  const expected = command === 'invite' ? 0 : command === 'narrow' || command === 'revoke' ? 1 : 3;
  if (positional.length !== expected) throw new BadInput(AUTHORITY_USAGE);

  if (command === 'revoke') return runRevoke(positional[0]!, one('--config'), keyDir, io, deps);

  // Validate input before touching the key store, so bad input never creates a key.
  const toolsFlag = one('--tools');
  const tools = toolsFlag === undefined ? undefined : toolsFlag.split(',');
  const prefixes = flags.get('--prefix');
  const expiresFlag = one('--expires');
  const expiresAt = expiresFlag === undefined ? undefined : parseExpires(expiresFlag, now);
  const session = one('--session');
  const fpFlags = flags.get('--fingerprint');
  let argConstraints: ArgConstraint[] | undefined;
  let window: { startMinute: number; endMinute: number } | undefined;
  let maxCalls: number | undefined;
  const once = flags.has('--once');
  const argValues: Record<string, string> = {};
  if (command === 'check') {
    for (const text of flags.get('--arg') ?? []) {
      const [name, value] = parseNameValue('--arg', text);
      if (Object.hasOwn(argValues, name)) throw new BadInput('--arg given twice for the same argument');
      argValues[name] = value;
    }
  } else {
    argConstraints = parseArgConstraints(flags.get('--arg') ?? [], flags.get('--arg-suffix') ?? []);
    const windowFlag = one('--window');
    window = windowFlag === undefined ? undefined : parseWindow(windowFlag);
    const maxCallsFlag = one('--max-calls');
    maxCalls = maxCallsFlag === undefined ? undefined : parseMaxCalls(maxCallsFlag);
    if (once && maxCalls !== undefined) throw new BadInput('--once and --max-calls cannot be used together');
  }
  const ruleSpec = {
    ...(argConstraints === undefined ? {} : { argConstraints }),
    ...(window === undefined ? {} : { window }),
    ...(maxCalls === undefined ? {} : { maxCalls }),
    ...(once ? { once: true } : {}),
  };

  if (command === 'invite') {
    if (tools === undefined || prefixes === undefined || expiresAt === undefined) {
      throw new BadInput('invite needs --tools, --prefix, and --expires');
    }
  } else if (command === 'narrow') {
    if (tools === undefined && prefixes === undefined && expiresAt === undefined && session === undefined && fpFlags === undefined && Object.keys(ruleSpec).length === 0) {
      throw new BadInput('narrow needs at least one restriction option');
    }
  } else if (fpFlags !== undefined && fpFlags.length > 1) {
    throw new BadInput('--fingerprint given twice');
  }
  const spendFlag = flags.has('--spend');
  if (spendFlag && one('--config') === undefined) throw new BadInput('--spend needs --config <path> for the usage store');

  let authority: Authority;
  try {
    authority = deps.authority ?? (await createAuthority({ now: () => now }));
  } catch (e) {
    if (e instanceof LoaderError) throw new KeyFailure('cannot load the Biscuit library');
    throw e;
  }

  try {
    if (command === 'invite') {
      const fingerprints = fpFlags === undefined ? undefined : parseFingerprintPairs(fpFlags);
      const { privateKey } = await loadOrCreateRootKey(authority.biscuit, keyDir);
      const token = buildInvitation(
        authority,
        privateKey,
        {
          tools: tools!,
          resourcePrefixes: prefixes!,
          expiresAt: expiresAt!,
          ...(session === undefined ? {} : { session }),
          ...(fingerprints === undefined ? {} : { fingerprints }),
        },
        ruleSpec,
      );
      io.stdout(`${authority.serialize(token)}\n`);
      return 0;
    }
    const publicKey = await loadRootPublicKey(authority.biscuit, keyDir);
    const token = authority.parse(positional[0]!, publicKey);
    if (command === 'narrow') {
      const fingerprints = fpFlags === undefined ? undefined : parseFingerprintPairs(fpFlags);
      const delegatedTo = one('--delegated-to');
      const narrowed = authority.narrow(token, {
        ...(tools === undefined ? {} : { tools }),
        ...(prefixes === undefined ? {} : { resourcePrefixes: prefixes }),
        ...(expiresAt === undefined ? {} : { expiresAt }),
        ...(session === undefined ? {} : { session }),
        ...(fingerprints === undefined ? {} : { fingerprints }),
        ...(delegatedTo === undefined ? {} : { delegatedTo }),
        ...ruleSpec,
      });
      io.stdout(`${authority.serialize(narrowed)}\n`);
      return 0;
    }
    const sep = positional[1]!.indexOf('__');
    if (sep <= 0) throw new BadInput('<tool> must look like alias__tool');
    const fingerprint = fpFlags?.[0];
    const configFlag = one('--config');
    if (configFlag !== undefined) {
      const store = await openRevocationStore(configFlag, deps);
      let revoked: boolean;
      try {
        revoked = (await Promise.all(token.revocationIds.map((rid) => store.isRevoked(rid)))).some(Boolean);
      } catch {
        throw new KeyFailure('cannot read the revocation file');
      }
      if (revoked) {
        io.stdout(`DENY revoked blocks=${token.blocks}\n`);
        return 1;
      }
    }
    const result = authority.authorize(token, {
      server: positional[1]!.slice(0, sep),
      tool: positional[1]!.slice(sep + 2),
      resource: positional[2]!,
      now,
      ...(Object.keys(argValues).length === 0 ? {} : { argValues }),
      ...(fingerprint === undefined ? {} : { fingerprint }),
      ...(session === undefined ? {} : { session }),
    });
    if (result.verdict === 'ALLOW' && spendFlag) {
      const usage = await openUsageStore(configFlag!, deps);
      let budgets: Array<{ revocationId: string; maxCalls: number }>;
      try {
        budgets = authority
          .blockBudgets(token)
          .flatMap((b) => (b.maxCalls === undefined ? [] : [{ revocationId: b.revocationId, maxCalls: b.maxCalls }]));
      } catch {
        throw new KeyFailure('cannot read the token budgets');
      }
      const spent = budgets.length === 0 ? 'ok' : await spendBudgets(usage, budgets);
      if (spent === 'error') throw new KeyFailure('cannot update the usage store');
      if (spent === 'exhausted') {
        io.stdout(`DENY budget blocks=${result.blocks}\n`);
        return 1;
      }
    }
    io.stdout(
      result.verdict === 'ALLOW'
        ? `ALLOW blocks=${result.blocks}\n`
        : `DENY ${result.reason} blocks=${result.blocks}\n`,
    );
    return result.verdict === 'ALLOW' ? 0 : 1;
  } catch (e) {
    if (e instanceof KeyStoreError) throw new KeyFailure(`key store error: ${e.code}`);
    if (e instanceof InvitationError) throw new BadInput(`invalid input: ${e.code}`);
    throw e;
  }
}

export async function runCli(argv: readonly string[], io: CliIo, deps: CliDeps = {}): Promise<0 | 1 | 2 | 3> {
  const command = argv[0];
  if (command === 'invite' || command === 'narrow' || command === 'check' || command === 'revoke') {
    try {
      return await runAuthority(argv, io, deps);
    } catch (e) {
      // Messages are fixed text or error codes, never token or key text.
      io.stderr(`${e instanceof BadInput || e instanceof KeyFailure ? e.message : 'internal error'}\n`);
      return e instanceof KeyFailure ? 3 : 2;
    }
  }
  if (command === 'task-scope' || command === 'task-start' || command === 'task-end') {
    return runTask(argv, io, deps);
  }
  if (command === 'init') {
    return runInit(
      argv.slice(1),
      io,
      { cwd: deps.cwd ?? process.cwd(), binPath: fileURLToPath(new URL('../bin/uninvited.mjs', import.meta.url)) },
    );
  }
  if (command !== 'approve' && command !== 'diff' && command !== 'status') return runFingerprint(argv, io);
  try {
    return await runPinning(argv, io, deps);
  } catch (e) {
    io.stderr(`${e instanceof Error ? e.message : String(e)}\n`);
    return e instanceof UpstreamFailure ? 3 : 2;
  }
}

