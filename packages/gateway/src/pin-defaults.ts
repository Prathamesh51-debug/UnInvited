import { readdir, realpath, lstat } from 'node:fs/promises';
import path from 'node:path';
import type { HttpServerConfig, StdioServerConfig } from './config.js';
import { MAX_SERVER_FILES } from './hash-files.js';

/** Directories `hash-files` skips; keep in step with SKIPPED_DIRS there. */
const SKIPPED_DIRS = new Set(['node_modules', '.git']);

export type PinReason =
  | 'not_stdio'
  | 'not_node'
  | 'no_script'
  | 'script_missing'
  | 'outside_workspace'
  | 'dir_missing'
  | 'too_many_files'
  | 'symlink'
  | 'unreadable';

export type PinSuggestion = { ok: true; dir: string } | { ok: false; reason: PinReason };

export interface PinFs {
  realpath(p: string): Promise<string>;
  /** Kind of the entry at p, or undefined when it does not exist. Does not follow symlinks. */
  kind(p: string): Promise<'file' | 'dir' | 'symlink' | 'other' | undefined>;
  readdir(p: string): Promise<string[]>;
}

export const nodePinFs: PinFs = {
  realpath: (p) => realpath(p),
  async kind(p) {
    try {
      const info = await lstat(p);
      if (info.isSymbolicLink()) return 'symlink';
      if (info.isDirectory()) return 'dir';
      if (info.isFile()) return 'file';
      return 'other';
    } catch {
      return undefined;
    }
  },
  readdir: (p) => readdir(p),
};

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function baseName(command: string): string {
  const parts = command.split(/[\\/]/);
  return (parts[parts.length - 1] ?? '').toLowerCase();
}

/** Count files under dir with the hash-files skip rules; false when over the limit. */
async function withinFileLimit(
  fs: PinFs,
  dir: string,
): Promise<{ ok: true } | { ok: false; reason: PinReason }> {
  let count = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    let names: string[];
    try {
      names = await fs.readdir(current);
    } catch {
      return { ok: false, reason: 'unreadable' };
    }
    for (const name of names) {
      const full = path.join(current, name);
      const kind = await fs.kind(full);
      if (kind === 'symlink') return { ok: false, reason: 'symlink' };
      if (kind === 'dir') {
        if (!SKIPPED_DIRS.has(name)) stack.push(full);
      } else if (kind === 'file') {
        count += 1;
        if (count > MAX_SERVER_FILES) return { ok: false, reason: 'too_many_files' };
      }
    }
  }
  return { ok: true };
}

/**
 * Suggest an `identityDir` for a `node` stdio server: the nearest ancestor of the
 * script holding a package.json, inside the workspace and below its root, else the
 * script's own directory. Returns a path relative to baseDir (POSIX separators).
 * An entry that already has an identityDir is returned unchanged.
 */
export async function suggestIdentityDir(
  server: StdioServerConfig | HttpServerConfig,
  baseDir: string,
  fs: PinFs = nodePinFs,
): Promise<PinSuggestion> {
  if (server.transport !== 'stdio') return { ok: false, reason: 'not_stdio' };
  if (server.identityDir !== undefined) return { ok: true, dir: server.identityDir };

  const cmd = baseName(server.command);
  if (cmd !== 'node' && cmd !== 'node.exe') return { ok: false, reason: 'not_node' };

  const script = server.args.find((a) => !a.startsWith('-'));
  if (script === undefined || script === '' || script.includes('\0')) {
    return { ok: false, reason: 'no_script' };
  }

  let realBase: string;
  let realScript: string;
  try {
    realBase = await fs.realpath(path.resolve(baseDir));
    const cwd = path.resolve(baseDir, server.cwd ?? '.');
    const scriptPath = path.resolve(cwd, script);
    if ((await fs.kind(scriptPath)) === undefined) return { ok: false, reason: 'script_missing' };
    realScript = await fs.realpath(scriptPath);
  } catch {
    return { ok: false, reason: 'script_missing' };
  }
  if ((await fs.kind(realScript)) !== 'file') return { ok: false, reason: 'script_missing' };
  if (!isInside(realBase, realScript)) return { ok: false, reason: 'outside_workspace' };

  const scriptDir = path.dirname(realScript);
  let chosen = scriptDir;
  let dir = scriptDir;
  while (dir !== realBase && isInside(realBase, dir)) {
    if ((await fs.kind(path.join(dir, 'package.json'))) === 'file') {
      chosen = dir;
      break;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  let realChosen: string;
  try {
    if ((await fs.kind(chosen)) !== 'dir') return { ok: false, reason: 'dir_missing' };
    realChosen = await fs.realpath(chosen);
  } catch {
    return { ok: false, reason: 'dir_missing' };
  }
  if (!isInside(realBase, realChosen)) return { ok: false, reason: 'outside_workspace' };

  const limit = await withinFileLimit(fs, realChosen);
  if (!limit.ok) return limit;

  const rel = path.relative(realBase, realChosen).replaceAll('\\', '/');
  return { ok: true, dir: rel === '' ? '.' : rel };
}

export interface PinWarning {
  alias: string;
  pkg: string;
  /** Literal template; no network call is made to find a real version. */
  suggestion: string;
}

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** Warn when a stdio server runs npx, pnpm dlx, or bunx on a package without an exact version. */
export function npxPinWarning(server: StdioServerConfig | HttpServerConfig): PinWarning | undefined {
  if (server.transport !== 'stdio') return undefined;
  const cmd = baseName(server.command);
  let rest: string[];
  if (cmd === 'npx' || cmd === 'npx.cmd' || cmd === 'bunx' || cmd === 'bunx.cmd') {
    rest = server.args;
  } else if (cmd === 'pnpm' || cmd === 'pnpm.cmd' || cmd === 'pnpm.exe') {
    if (server.args[0] !== 'dlx') return undefined;
    rest = server.args.slice(1);
  } else {
    return undefined;
  }

  const spec = rest.find((a) => !a.startsWith('-'));
  if (spec === undefined || spec === '') return undefined;

  const at = spec.lastIndexOf('@');
  if (at > 0 && EXACT_VERSION.test(spec.slice(at + 1))) return undefined;

  const pkg = at > 0 ? spec.slice(0, at) : spec;
  return { alias: server.alias, pkg, suggestion: `${pkg}@<exact version>` };
}
