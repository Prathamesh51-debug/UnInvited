import { readFile, stat } from 'node:fs/promises';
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
};

/**
 * Maps a raw request path (still percent-encoded, no query) to a file inside `root`.
 * Returns undefined if the path does not decode or leaves the root after resolving.
 */
export function resolveStaticPath(root: string, rawPath: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return undefined;
  }
  if (decoded.includes('\0')) return undefined;
  const absRoot = resolve(root);
  const rel = decoded === '/' ? 'index.html' : decoded.replace(/^[/\\]+/, '');
  const target = resolve(absRoot, rel);
  if (target !== absRoot && !target.startsWith(absRoot + sep)) return undefined;
  return target;
}

/** Serves one file. Returns false (nothing written) when the response should be a 404. */
export async function serveStatic(root: string, rawPath: string, head: boolean, res: ServerResponse): Promise<boolean> {
  const file = resolveStaticPath(root, rawPath);
  if (file === undefined) return false;
  try {
    const s = await stat(file);
    if (!s.isFile()) return false;
    const body = head ? undefined : await readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': s.size,
      'Cache-Control': 'no-cache',
    });
    res.end(body);
    return true;
  } catch {
    return false;
  }
}
