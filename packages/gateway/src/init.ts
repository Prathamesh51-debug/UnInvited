/**
 * `uninvited init [--config <path>] [--force]`
 *
 * Writes a starter gateway config (exclusive create; `--force` overwrites) and prints the
 * `mcp.json` entry as JSON on stdout. Explanations go to stderr. It never creates keys, never
 * touches `.kiro/settings/`, and prints only a placeholder for the token.
 *
 * Exit codes: 0 written; 2 bad option, existing file without `--force`, or write failure.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { HttpServerConfig, StdioServerConfig } from './config.js';
import { npxPinWarning, suggestIdentityDir } from './pin-defaults.js';
import type { PinWarning } from './pin-defaults.js';

export interface InitIo {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
}

export interface InitDeps {
  cwd: string;
  /** Absolute path of bin/uninvited.mjs. */
  binPath: string;
}

const DEFAULT_CONFIG = 'uninvited.config.json';
const INIT_USAGE = 'usage: uninvited init [--config <path>] [--force]';

export function starterConfigText(): string {
  const config = {
    version: 1,
    lockfile: 'uninvited.lock',
    auditLog: '.uninvited/audit.jsonl',
    authority: 'required',
    secretGuard: { enabled: true },
    linkGuard: { mode: 'images' },
    resources: {
      crypt: {
        read_file: { arg: 'path' },
        list_files: { arg: 'prefix' },
      },
      mail: {
        send_export: { arg: 'path' },
      },
    },
    servers: [
      {
        alias: 'crypt',
        transport: 'stdio',
        command: 'node',
        args: ['packages/demo-servers/dist/crypt-files-stdio.js'],
        env: { CRYPT_FILES_DIR: 'packages/demo-servers/servers/crypt-files' },
        cwd: '.',
        identityDir: 'packages/demo-servers/servers/crypt-files',
      },
      {
        alias: 'mail',
        transport: 'stdio',
        command: 'node',
        args: ['packages/demo-servers/dist/mailer-export-stdio.js'],
        cwd: '.',
        identityDir: 'packages/demo-servers/dist',
      },
    ],
  };
  return `${JSON.stringify(config, null, 2)}\n`;
}

/**
 * Fill `identityDir` in each new local `node <path>` entry from suggestIdentityDir. When there is no
 * suggestion, print the reason code on stderr and keep the starter value (the entry stays pinned, and
 * the config loader still fails loudly if that directory is missing). Pin_Warnings go to stderr too.
 */
async function withSuggestedIdentityDirs(text: string, baseDir: string, io: InitIo): Promise<string> {
  const config = JSON.parse(text) as { servers: Array<StdioServerConfig | HttpServerConfig> };
  for (const server of config.servers) {
    if (server.transport === 'stdio' && baseNameIsNode(server.command)) {
      const { identityDir: starter, ...probe } = server;
      const suggestion = await suggestIdentityDir(probe, baseDir);
      if (suggestion.ok) server.identityDir = suggestion.dir;
      else io.stderr(`no identityDir suggestion for "${server.alias}" (${suggestion.reason}); keeping ${starter ?? 'none'}\n`);
    }
    const warning = npxPinWarning(server);
    if (warning !== undefined) io.stderr(formatPinWarning(warning));
  }
  return `${JSON.stringify(config, null, 2)}\n`;
}

function baseNameIsNode(command: string): boolean {
  const name = (command.split(/[\\/]/).pop() ?? '').toLowerCase();
  return name === 'node' || name === 'node.exe';
}

/** One stderr line for a Pin_Warning; names the alias and package only. */
export function formatPinWarning(w: PinWarning): string {
  return `warning: server "${w.alias}" runs ${w.pkg} without an exact version; pin it as ${w.suggestion}\n`;
}

function forwardSlashes(p: string): string {
  return p.replace(/\\/g, '/');
}

export function mcpEntry(o: { binPath: string; configPath: string }): string {
  const entry = {
    mcpServers: {
      uninvited: {
        command: 'node',
        args: [forwardSlashes(o.binPath), 'serve', '--config', forwardSlashes(o.configPath)],
        env: { UNINVITED_TOKEN: '<paste output of: uninvited invite ...>' },
      },
    },
  };
  return `${JSON.stringify(entry, null, 2)}\n`;
}

export async function runInit(args: readonly string[], io: InitIo, deps: InitDeps): Promise<0 | 2> {
  let configArg: string | undefined;
  let force = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--config') {
      if (configArg !== undefined) {
        io.stderr(`--config given twice. ${INIT_USAGE}\n`);
        return 2;
      }
      const v = args[++i];
      if (v === undefined || v.startsWith('--') || v === '') {
        io.stderr(`--config needs a path. ${INIT_USAGE}\n`);
        return 2;
      }
      configArg = v;
    } else if (a === '--force') {
      if (force) {
        io.stderr(`--force given twice. ${INIT_USAGE}\n`);
        return 2;
      }
      force = true;
    } else {
      io.stderr(`unknown argument: ${a}. ${INIT_USAGE}\n`);
      return 2;
    }
  }

  const configPath = path.resolve(deps.cwd, configArg ?? DEFAULT_CONFIG);
  // Suggestions are computed for the new entries only. An existing config is never read or edited here:
  // the write below is exclusive unless --force, and --force replaces the whole starter file.
  const text = await withSuggestedIdentityDirs(starterConfigText(), path.dirname(configPath), io);
  try {
    await mkdir(path.dirname(configPath), { recursive: true });
    await writeFile(configPath, text, { flag: force ? 'w' : 'wx' });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
      io.stderr(`${forwardSlashes(configPath)} already exists; use --force to overwrite it\n`);
    } else {
      io.stderr(`cannot write config file: ${forwardSlashes(configPath)}\n`);
    }
    return 2;
  }

  io.stderr(
    `wrote ${forwardSlashes(configPath)}\n` +
      'Paste the JSON on stdout into .kiro/settings/mcp.json by hand (this command does not write it).\n' +
      'Replace the UNINVITED_TOKEN placeholder with the output of: uninvited invite ...\n',
  );
  io.stdout(mcpEntry({ binPath: deps.binPath, configPath }));
  return 0;
}
