import { execFile } from 'node:child_process';
import { chmod, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { loadBiscuit } from '../src/biscuit-loader.js';
import { KeyStoreError, defaultKeyDir, loadOrCreateRootKey, loadRootPublicKey } from '../src/keystore.js';

const exec = promisify(execFile);
const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'uninvited-ks-'));
  dirs.push(d);
  return join(d, 'keys');
}

afterEach(async () => {
  for (const d of dirs.splice(0)) {
    await rm(d, { recursive: true, force: true });
  }
});

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    return e instanceof KeyStoreError ? e.code : `other:${String(e)}`;
  }
}

// Creating a key directory on Windows spawns whoami and icacls, so a case costs several process starts.
// Under a full parallel run those starts queue behind other workers; give them room instead of the 5 s default.
const PROCESS_SPAWN_TIMEOUT_MS = 30_000;

describe('keystore', { timeout: PROCESS_SPAWN_TIMEOUT_MS }, () => {
  it('defaultKeyDir is ~/.uninvited (string only)', () => {
    expect(defaultKeyDir()).toBe(join(homedir(), '.uninvited'));
  });

  it('create then reload gives the same public key', async () => {
    const b = await loadBiscuit();
    const dir = await tempDir();
    const first = await loadOrCreateRootKey(b, dir);
    expect(first.created).toBe(true);
    const second = await loadOrCreateRootKey(b, dir);
    expect(second.created).toBe(false);
    expect(second.publicKey.toString()).toBe(first.publicKey.toString());
    expect((await loadRootPublicKey(b, dir)).toString()).toBe(first.publicKey.toString());
  });

  it('initializes one key pair when two callers open the same empty directory', async () => {
    const b = await loadBiscuit();
    const dir = await tempDir();
    const pair = await Promise.all([loadOrCreateRootKey(b, dir), loadOrCreateRootKey(b, dir)]);
    expect(pair.map((result) => result.created).sort()).toEqual([false, true]);
    expect(pair[0]?.publicKey.toString()).toBe(pair[1]?.publicKey.toString());
    expect((await loadRootPublicKey(b, dir)).toString()).toBe(pair[0]?.publicKey.toString());
    expect((await readdir(dir)).sort()).toEqual(['root.key', 'root.pub']);
  });

  it('missing root.pub gives missing', async () => {
    const b = await loadBiscuit();
    const dir = await tempDir();
    expect(await codeOf(loadRootPublicKey(b, dir))).toBe('missing');
  });

  it('corrupt root.pub and root.key give corrupt without key text', async () => {
    const b = await loadBiscuit();
    const dir = await tempDir();
    await loadOrCreateRootKey(b, dir);
    await writeFile(join(dir, 'root.pub'), 'not-a-key\n');
    expect(await codeOf(loadRootPublicKey(b, dir))).toBe('corrupt');
    expect(await codeOf(loadOrCreateRootKey(b, dir))).toBe('corrupt');

    const dir2 = await tempDir();
    await loadOrCreateRootKey(b, dir2);
    await writeFile(join(dir2, 'root.key'), 'SECRETTEXT\n');
    try {
      await loadOrCreateRootKey(b, dir2);
      expect.unreachable();
    } catch (e) {
      expect((e as KeyStoreError).code).toBe('corrupt');
      expect((e as Error).message).not.toContain('SECRETTEXT');
    }
  });

  it.skipIf(process.platform === 'win32')('uses modes 0700 and 0600 and rejects looser ones', async () => {
    const b = await loadBiscuit();
    const dir = await tempDir();
    await loadOrCreateRootKey(b, dir);
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    expect((await stat(join(dir, 'root.key'))).mode & 0o777).toBe(0o600);
    await chmod(join(dir, 'root.key'), 0o644);
    expect(await codeOf(loadOrCreateRootKey(b, dir))).toBe('perms');
    await chmod(join(dir, 'root.key'), 0o600);
    await chmod(dir, 0o755);
    expect(await codeOf(loadOrCreateRootKey(b, dir))).toBe('perms');
  });

  it.skipIf(process.platform !== 'win32')('icacls lists only the current user', async () => {
    const b = await loadBiscuit();
    const dir = await tempDir();
    await loadOrCreateRootKey(b, dir);
    const user = (await exec('whoami')).stdout.trim();
    const listing = (await exec('icacls', [dir])).stdout;
    const aceLines = listing
      .split(/\r?\n/)
      .filter((l) => l.includes(':(') );
    expect(aceLines.length).toBeGreaterThan(0);
    for (const line of aceLines) {
      expect(line.toLowerCase()).toContain(user.toLowerCase());
    }
    console.error(listing);
  });
});
