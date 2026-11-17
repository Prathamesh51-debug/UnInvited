/**
 * `uninvited fingerprint <file> [<file2>]`
 *
 * Exit codes:
 *   0  one file (prints its fingerprint), or two files with the same fingerprint
 *   1  two files with different fingerprints (prints both and one line per changed field)
 *   2  bad input: unknown command, wrong argument count, unreadable file, file over
 *      1 MiB, invalid JSON, or not an object with a string `name` and an object
 *      `inputSchema`. Nothing goes to stdout; one message goes to stderr.
 */
import { readFile, stat } from 'node:fs/promises';
import { canonicalize, diffTools, fingerprintTool } from '@uninvited/core';
import type { ToolDefinition } from '@uninvited/core';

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

export async function runCli(argv: readonly string[], io: CliIo): Promise<0 | 1 | 2> {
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
