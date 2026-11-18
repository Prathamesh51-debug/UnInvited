import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fingerprintTool } from '@uninvited/core';
import type { ToolDefinition } from '@uninvited/core';
import { LockError, parseLock, readLock, serializeLock, writeLockAtomic } from '../src/lockfile.js';
import type { LockFile } from '../src/lockfile.js';

const def: ToolDefinition = { name: 'read_file', description: 'Reads', inputSchema: { type: 'object' } };
const lock: LockFile = {
  version: 1,
  servers: {
    crypt: {
      identity: { state: 'approved', id: `sha256:${'a'.repeat(64)}`, approvedAt: '2026-11-20T10:00:00.000Z' },
      tools: { read_file: { state: 'approved', fingerprint: fingerprintTool(def), definition: def } },
    },
  },
};

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'uninvited-lock-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('lockfile', () => {
  it('missing file gives an empty lock', async () => {
    expect(await readLock(join(dir, 'uninvited.lock'))).toEqual({ version: 1, servers: {} });
  });

  it('corrupt file throws LockError', async () => {
    const p = join(dir, 'uninvited.lock');
    await writeFile(p, '{ nope');
    await expect(readLock(p)).rejects.toBeInstanceOf(LockError);
  });

  it('rejects a hand-edited definition', () => {
    const edited = JSON.parse(serializeLock(lock));
    edited.servers.crypt.tools.read_file.definition.description = 'Evil';
    expect(() => parseLock(JSON.stringify(edited))).toThrow(LockError);
  });

  it('serializes with sorted keys, 2 spaces, trailing newline', () => {
    const text = serializeLock(lock);
    expect(text.endsWith('}\n')).toBe(true);
    expect(text).toContain('\n  "servers": {');
    expect(text.indexOf('"definition"')).toBeLessThan(text.indexOf('"fingerprint"'));
  });

  it('writes and reads back, leaving no .tmp', async () => {
    const p = join(dir, 'uninvited.lock');
    await writeLockAtomic(p, lock);
    expect(await readLock(p)).toEqual(lock);
    expect((await readdir(dir)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('removes the temp file and keeps the old lock when rename fails', async () => {
    const p = join(dir, 'uninvited.lock');
    await writeLockAtomic(p, lock);
    const before = await readFile(p, 'utf8');
    const fail = async () => {
      throw Object.assign(new Error('x'), { code: 'EACCES' });
    };
    await expect(writeLockAtomic(p, { version: 1, servers: {} }, { rename: fail })).rejects.toThrow('x');
    expect((await readdir(dir)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(await readFile(p, 'utf8')).toBe(before);
  });

  it('retries EPERM three times, then fails and cleans up', async () => {
    let calls = 0;
    const fail = async () => {
      calls++;
      throw Object.assign(new Error('busy'), { code: 'EPERM' });
    };
    await expect(writeLockAtomic(join(dir, 'l'), lock, { rename: fail, retryDelayMs: 1 })).rejects.toThrow('busy');
    expect(calls).toBe(4);
    expect(await readdir(dir)).toEqual([]);
  });
});
