import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashServerFiles } from '../src/index.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'uninvited-hash-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('hashServerFiles', () => {
  it('returns POSIX paths sorted by code unit with SHA-256 of raw bytes', async () => {
    await mkdir(path.join(dir, 'sub'));
    await writeFile(path.join(dir, 'b.js'), 'bee');
    await writeFile(path.join(dir, 'C.js'), 'CEE');
    await writeFile(path.join(dir, 'sub', 'a.js'), 'a');
    const result = await hashServerFiles(dir);
    expect(result.map((f) => f.path)).toEqual(['C.js', 'b.js', 'sub/a.js']);
    expect(result[1]?.sha256).toBe(createHash('sha256').update('bee').digest('hex'));
  });

  it('skips node_modules and .git', async () => {
    await mkdir(path.join(dir, 'node_modules'));
    await mkdir(path.join(dir, '.git'));
    await writeFile(path.join(dir, 'node_modules', 'x.js'), 'x');
    await writeFile(path.join(dir, '.git', 'HEAD'), 'h');
    await writeFile(path.join(dir, 'main.js'), 'm');
    expect((await hashServerFiles(dir)).map((f) => f.path)).toEqual(['main.js']);
  });

  it('changes the digest when one byte changes', async () => {
    const file = path.join(dir, 'main.js');
    await writeFile(file, 'abc');
    const before = await hashServerFiles(dir);
    await writeFile(file, 'abd');
    const after = await hashServerFiles(dir);
    expect(after[0]?.sha256).not.toBe(before[0]?.sha256);
  });

  it('rejects more files than the limit', async () => {
    for (const n of ['1', '2', '3']) await writeFile(path.join(dir, n), n);
    await expect(hashServerFiles(dir, 2)).rejects.toThrow(/more than 2 files/);
    await expect(hashServerFiles(dir, 3)).resolves.toHaveLength(3);
  });

  it('rejects symlinks', async (ctx) => {
    await writeFile(path.join(dir, 'real.js'), 'r');
    try {
      await symlink(path.join(dir, 'real.js'), path.join(dir, 'link.js'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EPERM') return ctx.skip();
      throw err;
    }
    await expect(hashServerFiles(dir)).rejects.toThrow(/symlink/);
  });
});
