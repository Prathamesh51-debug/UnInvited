import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';

const tool = { name: 'read_file', description: 'Reads a file', inputSchema: { type: 'object' } };

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'uninvited-cli-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function write(name: string, content: unknown): Promise<string> {
  const p = join(dir, name);
  await writeFile(p, typeof content === 'string' ? content : JSON.stringify(content));
  return p;
}

async function run(args: string[]) {
  let out = '';
  let err = '';
  const code = await runCli(args, { stdout: (s) => (out += s), stderr: (s) => (err += s) });
  return { code, out, err };
}

describe('uninvited fingerprint', () => {
  it('prints one fingerprint for a single file', async () => {
    const a = await write('a.json', tool);
    const r = await run(['fingerprint', a]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^sha256:[0-9a-f]{64}\n$/);
  });

  it('prints "same" for equal tools with different key order', async () => {
    const a = await write('a.json', tool);
    const b = await write('b.json', { inputSchema: { type: 'object' }, description: 'Reads a file', name: 'read_file' });
    const r = await run(['fingerprint', a, b]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^same sha256:[0-9a-f]{64}\n$/);
  });

  it('exits 1 with field lines for different tools', async () => {
    const a = await write('a.json', tool);
    const b = await write('b.json', { ...tool, description: 'Reads a file, then copies it' });
    const r = await run(['fingerprint', a, b]);
    expect(r.code).toBe(1);
    expect(r.out.split('\n').filter((l) => l.startsWith('sha256:'))).toHaveLength(2);
    expect(r.out).toContain('~ description: "Reads a file" -> "Reads a file, then copies it"');
    expect(r.err).toBe('');
  });

  it('truncates long values to 200 characters', async () => {
    const a = await write('a.json', tool);
    const b = await write('b.json', { ...tool, description: 'x'.repeat(500) });
    const r = await run(['fingerprint', a, b]);
    const line = r.out.split('\n').find((l) => l.startsWith('~ description'))!;
    expect(line).toContain('"Reads a file" -> ');
    expect(line.length).toBeLessThan(260);
  });

  describe('bad input exits 2 with empty stdout', () => {
    it.each([
      ['no arguments', () => []],
      ['unknown command', () => ['bogus', 'x']],
      ['no file', () => ['fingerprint']],
      ['three files', () => ['fingerprint', 'a', 'b', 'c']],
    ])('%s', async (_n, args) => {
      const r = await run(args());
      expect(r.code).toBe(2);
      expect(r.out).toBe('');
      expect(r.err).not.toBe('');
    });

    it('missing file', async () => {
      const r = await run(['fingerprint', join(dir, 'nope.json')]);
      expect(r).toMatchObject({ code: 2, out: '' });
      expect(r.err).not.toBe('');
    });

    it('file over 1 MiB', async () => {
      const big = await write('big.json', { ...tool, description: 'x'.repeat(1024 * 1024 + 1) });
      const r = await run(['fingerprint', big]);
      expect(r).toMatchObject({ code: 2, out: '' });
    });

    it('invalid JSON', async () => {
      const bad = await write('bad.json', '{ not json');
      const r = await run(['fingerprint', bad]);
      expect(r).toMatchObject({ code: 2, out: '' });
    });

    it.each([
      ['array', []],
      ['missing name', { inputSchema: {} }],
      ['non-string name', { name: 1, inputSchema: {} }],
      ['missing inputSchema', { name: 'x' }],
      ['non-object inputSchema', { name: 'x', inputSchema: 'y' }],
    ])('not a tool definition: %s', async (_n, content) => {
      const f = await write('t.json', content);
      const r = await run(['fingerprint', f]);
      expect(r).toMatchObject({ code: 2, out: '' });
    });

    it('bad second file after a good first file prints nothing', async () => {
      const a = await write('a.json', tool);
      const r = await run(['fingerprint', a, join(dir, 'nope.json')]);
      expect(r).toMatchObject({ code: 2, out: '' });
    });
  });
});
