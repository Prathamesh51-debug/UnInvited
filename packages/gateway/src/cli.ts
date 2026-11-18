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
 * Upstreams start only when needed (`diff` and `status` never start a server whose identity is not
 * approved and equal) and are closed before returning.
 */
import { readFile, stat } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/client';
import path from 'node:path';
import { canonicalize, diffTools, fingerprintTool } from '@uninvited/core';
import type { ToolDefinition } from '@uninvited/core';
import { loadConfig } from './config.js';
import type { GatewayConfig } from './config.js';
import { readLock, writeLockAtomic } from './lockfile.js';
import { approveServer, evaluateIdentity, evaluateTool } from './pins.js';
import { defaultConnector, listAllTools, resolveIdentity } from './upstream.js';
import type { UpstreamConnector, UpstreamServer } from './upstream.js';

export interface CliIo {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
}

const MAX_BYTES = 1024 * 1024;
const MAX_VALUE_CHARS = 200;
const USAGE = 'usage: uninvited fingerprint <file> [<file2>]';

class BadInput extends Error {}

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

async function runPinning(argv: readonly string[], io: CliIo, deps: CliDeps): Promise<0 | 1 | 2 | 3> {
  const args: string[] = [];
  let configArg = 'uninvited.config.json';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--config') {
      const v = argv[++i];
      if (v === undefined) throw new BadInput('--config needs a path');
      configArg = v;
    } else args.push(a);
  }
  const [command, alias, tool, ...extra] = args;
  const max = command === 'status' ? 1 : 3;
  if (args.length > max || extra.length > 0 || (command !== 'status' && alias === undefined)) throw new BadInput(PINNING_USAGE);

  const cwd = deps.cwd ?? process.cwd();
  const connector = deps.connector ?? defaultConnector;
  const config: GatewayConfig = await loadConfig(path.resolve(cwd, configArg));
  const lock = await readLock(config.lockfile);

  if (command === 'status') {
    const lines: string[] = [];
    let allOk = true;
    for (const server of config.servers) {
      const idOut = await resolveIdentity(server, config.baseDir);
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
  const idOut = await resolveIdentity(server, config.baseDir);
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
  const lines: string[] = [];
  if (tool === undefined) lines.push(`approved ${alias}: identity ${idOut.id} and ${chosen.length} tools`);
  else lines.push(`approved ${alias}/${tool}`);
  for (const t of chosen) {
    lines.push(`  ${t.name} ${next.servers[alias!]!.tools[t.name]!.fingerprint}`);
    const old = entry?.tools[t.name]?.definition;
    if (old !== undefined) for (const l of changeLines(old, t)) lines.push(`  ${l}`);
  }
  await writeLockAtomic(config.lockfile, next);
  io.stdout(`${lines.join('\n')}\n`);
  return 0;
}


export async function runCli(argv: readonly string[], io: CliIo, deps: CliDeps = {}): Promise<0 | 1 | 2 | 3> {
  const command = argv[0];
  if (command !== 'approve' && command !== 'diff' && command !== 'status') return runFingerprint(argv, io);
  try {
    return await runPinning(argv, io, deps);
  } catch (e) {
    io.stderr(`${e instanceof Error ? e.message : String(e)}\n`);
    return e instanceof UpstreamFailure ? 3 : 2;
  }
}
