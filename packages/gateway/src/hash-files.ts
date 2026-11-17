import { createHash } from 'node:crypto';
import { readdir, readFile, lstat } from 'node:fs/promises';
import path from 'node:path';
import type { FileDigest } from '@uninvited/core';

const SKIPPED_DIRS = new Set(['node_modules', '.git']);
export const MAX_SERVER_FILES = 2000;

/**
 * Hash every regular file under rootDir (SHA-256 of raw bytes), sorted by POSIX
 * relative path. Skips node_modules and .git. Rejects symlinks and more than
 * maxFiles files. `maxFiles` is optional so tests can use a small limit.
 */
export async function hashServerFiles(
  rootDir: string,
  maxFiles: number = MAX_SERVER_FILES,
): Promise<FileDigest[]> {
  const root = path.resolve(rootDir);
  const found: string[] = [];

  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const info = await lstat(full);
      if (info.isSymbolicLink()) {
        throw new Error(`symlink not allowed: ${path.relative(root, full).replaceAll('\\', '/')}`);
      }
      if (info.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name)) continue;
        await walk(full);
      } else if (info.isFile()) {
        found.push(full);
        if (found.length > maxFiles) {
          throw new Error(`more than ${maxFiles} files under server directory`);
        }
      }
    }
  }

  await walk(root);

  const out: FileDigest[] = [];
  for (const full of found) {
    const rel = path.relative(root, full).replaceAll('\\', '/');
    const bytes = await readFile(full);
    out.push({ path: rel, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}
