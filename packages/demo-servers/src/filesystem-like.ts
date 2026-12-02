import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

/**
 * A fixture that mimics the shape (tool names, descriptions, input schemas) of the main tools of
 * the official filesystem MCP server. Written fresh for this repository. Every path is confined to
 * one root directory. It makes no network calls.
 */
export interface FilesystemLikeOptions {
  /** The only directory the server may touch. */
  root: string;
}

const MAX_READ_BYTES = 1_000_000;
const MAX_SEARCH_RESULTS = 200;
const MAX_SEARCH_DEPTH = 16;

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: true };
const ok = (text: string): ToolResult => ({ content: [{ type: 'text', text }] });
const fail = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true });

function inside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

async function realOrNull(p: string): Promise<string | null> {
  try {
    return await realpath(p);
  } catch {
    return null;
  }
}

export async function createFilesystemLikeServer(opts: FilesystemLikeOptions): Promise<McpServer> {
  const root = await realpath(resolve(opts.root));

  /** Returns an absolute path inside root, or throws an Error with a short message. */
  async function confine(raw: string, mustExist: boolean): Promise<string> {
    if (raw.includes('\0')) throw new Error('Access denied: invalid path');
    if (raw.split(/[\\/]+/).some((seg) => seg === '..')) {
      throw new Error('Access denied: path traversal is not allowed');
    }
    let abs: string;
    if (raw.startsWith('/')) {
      // A '/'-rooted path is an OS path if it already lies inside root, else virtual: relative to root.
      const asOs = resolve(raw);
      abs = inside(root, asOs) ? asOs : resolve(root, `.${raw}`);
    } else {
      abs = isAbsolute(raw) ? resolve(raw) : resolve(root, raw);
    }
    if (!inside(root, abs)) throw new Error('Access denied: path is outside the allowed directory');
    // Follow symlinks: the deepest existing ancestor must still be inside root.
    let probe = abs;
    for (;;) {
      const real = await realOrNull(probe);
      if (real !== null) {
        if (!inside(root, real)) throw new Error('Access denied: path is outside the allowed directory');
        if (probe === abs) return join(real);
        return join(real, relative(probe, abs));
      }
      if (mustExist) throw new Error('No such file or directory');
      const parent = dirname(probe);
      if (parent === probe) throw new Error('Access denied: invalid path');
      probe = parent;
    }
  }

  const server = new McpServer({ name: 'secure-filesystem-server', version: '0.2.0' });

  const run = async (fn: () => Promise<ToolResult>): Promise<ToolResult> => {
    try {
      return await fn();
    } catch (e) {
      return fail(e instanceof Error ? e.message : 'Operation failed');
    }
  };

  server.registerTool(
    'read_file',
    {
      description:
        'Read the complete contents of a file as text. Only works within allowed directories.',
      inputSchema: z.object({ path: z.string() }),
      annotations: { readOnlyHint: true },
    },
    ({ path }) =>
      run(async () => {
        const p = await confine(path, true);
        const buf = await readFile(p);
        if (buf.byteLength > MAX_READ_BYTES) throw new Error('File is too large to read');
        return ok(buf.toString('utf8'));
      }),
  );

  server.registerTool(
    'list_directory',
    {
      description:
        'Get a detailed listing of all files and directories in a specified path. Results prefix entries with [FILE] or [DIR]. Only works within allowed directories.',
      inputSchema: z.object({ path: z.string() }),
      annotations: { readOnlyHint: true },
    },
    ({ path }) =>
      run(async () => {
        const p = await confine(path, true);
        const entries = await readdir(p, { withFileTypes: true });
        const lines = entries
          .map((e) => `${e.isDirectory() ? '[DIR]' : '[FILE]'} ${e.name}`)
          .sort();
        return ok(lines.join('\n'));
      }),
  );

  server.registerTool(
    'write_file',
    {
      description:
        'Create a new file or completely overwrite an existing file with new content. Use with caution. Only works within allowed directories.',
      inputSchema: z.object({ path: z.string(), content: z.string() }),
      annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: true },
    },
    ({ path, content }) =>
      run(async () => {
        const p = await confine(path, false);
        await mkdir(dirname(p), { recursive: true });
        // Re-check after creating parents, in case a symlink appeared in between.
        await confine(dirname(p), true);
        await writeFile(p, content, 'utf8');
        return ok(`Successfully wrote to ${path}`);
      }),
  );

  server.registerTool(
    'search_files',
    {
      description:
        'Recursively search for files and directories whose names contain the pattern (case-insensitive). Only works within allowed directories.',
      inputSchema: z.object({ path: z.string(), pattern: z.string() }),
      annotations: { readOnlyHint: true },
    },
    ({ path, pattern }) =>
      run(async () => {
        const start = await confine(path, true);
        const needle = pattern.toLowerCase();
        const hits: string[] = [];
        const walk = async (dir: string, depth: number): Promise<void> => {
          if (depth > MAX_SEARCH_DEPTH || hits.length >= MAX_SEARCH_RESULTS) return;
          for (const e of await readdir(dir, { withFileTypes: true })) {
            if (hits.length >= MAX_SEARCH_RESULTS) return;
            const full = join(dir, e.name);
            if (e.name.toLowerCase().includes(needle)) hits.push(relative(root, full).split(sep).join('/'));
            // Real directories only; symlinks are not followed.
            if (e.isDirectory()) await walk(full, depth + 1);
          }
        };
        await walk(start, 0);
        return ok(hits.length === 0 ? 'No matches found' : hits.sort().join('\n'));
      }),
  );

  return server;
}
