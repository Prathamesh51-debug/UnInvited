import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { runInit } from '../src/init.js';

let dir: string;
const binPath = path.join(os.tmpdir(), 'fake', 'bin', 'uninvited.mjs');

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'uninvited-init-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function run(args: string[]) {
  let out = '';
  let err = '';
  const code = await runInit(args, { stdout: (s) => (out += s), stderr: (s) => (err += s) }, { cwd: dir, binPath });
  return { code, out, err };
}

describe('uninvited init', () => {
  it('writes a parseable starter config and prints a JSON-only entry', async () => {
    const r = await run([]);
    expect(r.code).toBe(0);
    const cfgPath = path.join(dir, 'uninvited.config.json');
    expect(() => parseConfig(readFileSyncText(cfgPath), dir)).not.toThrow();
    const entry = JSON.parse(r.out) as { mcpServers: Record<string, { command: string; args: string[] }> };
    expect(Object.keys(entry.mcpServers)).toEqual(['uninvited']);
    const args = entry.mcpServers['uninvited']!.args;
    expect(args.at(-1)).toBe(cfgPath.replace(/\\/g, '/'));
    expect(args.at(-1)).not.toContain('\\');
    expect(r.err).toContain('mcp.json');
  });

  it('refuses to overwrite without --force and names --force', async () => {
    const cfgPath = path.join(dir, 'uninvited.config.json');
    await writeFile(cfgPath, 'keep me');
    const r = await run([]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('--force');
    expect(r.out).toBe('');
    expect(await readFile(cfgPath, 'utf8')).toBe('keep me');
  });

  it('overwrites with --force', async () => {
    const cfgPath = path.join(dir, 'uninvited.config.json');
    await writeFile(cfgPath, 'old');
    const r = await run(['--force']);
    expect(r.code).toBe(0);
    expect(await readFile(cfgPath, 'utf8')).not.toBe('old');
  });

  it('honors --config', async () => {
    const r = await run(['--config', 'sub/my.json']);
    expect(r.code).toBe(0);
    expect(existsSync(path.join(dir, 'sub', 'my.json'))).toBe(true);
  });

  it.each([
    [['--bogus']],
    [['--config']],
    [['--config', '--force']],
    [['--config', 'a.json', '--config', 'b.json']],
    [['--force', '--force']],
    [['positional']],
  ])('bad flags %j write nothing and exit 2', async (args) => {
    const r = await run(args);
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(await readdir(dir)).toEqual([]);
  });

  it('creates no .kiro/settings and no key files', async () => {
    await run([]);
    expect(existsSync(path.join(dir, '.kiro'))).toBe(false);
    const files = await readdir(dir, { recursive: true });
    expect(files.filter((f) => /\.(key|pem)$|root-key/.test(String(f)))).toEqual([]);
  });
});

import { readFileSync } from 'node:fs';
function readFileSyncText(p: string): string {
  return readFileSync(p, 'utf8');
}
