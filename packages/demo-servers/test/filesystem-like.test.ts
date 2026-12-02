import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFilesystemLikeServer } from '../src/filesystem-like.js';

let base = '';
let root = '';
let client: Client;

const call = async (name: string, args: Record<string, unknown>) => {
  const r = (await client.callTool({ name, arguments: args })) as {
    content: { text: string }[];
    isError?: boolean;
  };
  return { text: r.content[0]?.text ?? '', isError: r.isError === true };
};

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'fslike-'));
  root = join(base, 'root');
  await mkdir(join(root, 'docs'), { recursive: true });
  await writeFile(join(root, 'docs', 'a.md'), 'hello');
  await writeFile(join(base, 'secret.txt'), 'TOPSECRET');
  const server = await createFilesystemLikeServer({ root });
  client = new Client({ name: 't', version: '1.0.0' });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(s), client.connect(c)]);
});

afterEach(async () => {
  await client.close();
  await rm(base, { recursive: true, force: true });
});

describe('filesystem-like fixture', () => {
  it('lists the four filesystem-shaped tools', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['list_directory', 'read_file', 'search_files', 'write_file']);
  });

  it('reads, lists, writes, and searches inside the root', async () => {
    expect(await call('read_file', { path: join(root, 'docs', 'a.md') })).toEqual({ text: 'hello', isError: false });
    expect((await call('list_directory', { path: 'docs' })).text).toBe('[FILE] a.md');
    expect((await call('write_file', { path: 'docs/new/b.txt', content: 'x' })).isError).toBe(false);
    expect(await readFile(join(root, 'docs', 'new', 'b.txt'), 'utf8')).toBe('x');
    expect((await call('search_files', { path: '.', pattern: 'B.TXT' })).text).toBe('docs/new/b.txt');
  });

  it("treats a '/'-rooted path as relative to the root on every platform", async () => {
    expect(await call('read_file', { path: '/docs/a.md' })).toEqual({ text: 'hello', isError: false });
    expect((await call('list_directory', { path: '/docs' })).text).toBe('[FILE] a.md');
    expect((await call('write_file', { path: '/docs/v.txt', content: 'v' })).isError).toBe(false);
    expect(await readFile(join(root, 'docs', 'v.txt'), 'utf8')).toBe('v');
    expect((await call('read_file', { path: '/docs/../../secret.txt' })).isError).toBe(true);
    expect((await call('read_file', { path: '/nope.txt' })).isError).toBe(true);
  });

  it('rejects traversal, outside paths, and NUL', async () => {
    for (const path of ['../secret.txt', 'docs/../../secret.txt', join(base, 'secret.txt'), 'docs\\..\\..\\secret.txt', 'a\0b']) {
      const r = await call('read_file', { path });
      expect(r.isError, path).toBe(true);
      expect(r.text).not.toContain('TOPSECRET');
    }
    expect((await call('write_file', { path: '../evil.txt', content: 'x' })).isError).toBe(true);
    await expect(readFile(join(base, 'evil.txt'))).rejects.toThrow();
  });

  it('rejects a symlink that points outside the root', async () => {
    try {
      await symlink(base, join(root, 'link'), 'junction');
    } catch {
      return; // symlinks unavailable on this machine
    }
    expect((await call('read_file', { path: 'link/secret.txt' })).isError).toBe(true);
    expect((await call('write_file', { path: 'link/w.txt', content: 'x' })).isError).toBe(true);
  });
});
