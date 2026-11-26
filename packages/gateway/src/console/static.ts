// Static files for the console UI, only from the built console-ui directory (requirements 3.7, 12.2, 12.3).
import { readFile, realpath, stat } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { extname, resolve, sep } from 'node:path';

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

export const INDEX_FILE = 'console.html';
export const NOT_BUILT_TEXT = 'UI not built. Run: pnpm --filter @uninvited/dashboard build:console\n';

/**
 * Maps a raw request path (percent-encoded, no query) to a file inside `root`. Returns undefined for
 * undecodable paths, NUL, backslashes, `..` segments, or any result outside the root.
 */
export function resolveStaticPath(root: string, rawPath: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return undefined;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return undefined;
  if (decoded.split('/').some((s) => s === '..')) return undefined;
  const absRoot = resolve(root);
  const rel = decoded === '/' ? INDEX_FILE : decoded.replace(/^\/+/, '');
  const target = resolve(absRoot, rel);
  if (target !== absRoot && !target.startsWith(absRoot + sep)) return undefined;
  return target;
}

/** Serves one file with GET or HEAD. Returns false (nothing written) when the answer is 404. */
export async function serveStatic(
  root: string,
  rawPath: string,
  head: boolean,
  res: ServerResponse,
): Promise<boolean> {
  const file = resolveStaticPath(root, rawPath);
  if (file === undefined) return false;
  try {
    // A symlink inside the directory must not lead out of it.
    const realRoot = await realpath(root);
    const realFile = await realpath(file);
    if (!realFile.startsWith(realRoot + sep)) return false;
    const s = await stat(realFile);
    if (!s.isFile()) return false;
    const body = head ? undefined : await readFile(realFile);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(realFile).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': s.size,
      'Cache-Control': 'no-cache',
    });
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

/** True when the asset directory exists. */
export async function assetsBuilt(root: string): Promise<boolean> {
  try {
    return (await stat(root)).isDirectory();
  } catch {
    return false;
  }
}

/** The plain-text page served at `/` when the UI is not built; the API keeps working. */
export function serveNotBuilt(head: boolean, res: ServerResponse): void {
  const body = Buffer.from(NOT_BUILT_TEXT, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(head ? undefined : body);
}
