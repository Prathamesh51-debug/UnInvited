import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createFileRevocationStore,
  createMemoryRevocationStore,
  REVOCATION_FILE_NAME,
} from '../src/revocation-store.js';
import type { RevocationStore } from '../src/revocation-store.js';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'uninvited-revoke-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function shared(make: () => RevocationStore) {
  it('reports a revoked id and not an unrevoked one', async () => {
    const s = make();
    expect(await s.isRevoked(A)).toBe(false);
    await s.revoke(A);
    expect(await s.isRevoked(A)).toBe(true);
    expect(await s.isRevoked(B)).toBe(false);
  });

  it('revoking twice is harmless', async () => {
    const s = make();
    await s.revoke(A);
    await s.revoke(A);
    expect(await s.isRevoked(A)).toBe(true);
  });

  it('rejects an id that could split a line', async () => {
    const s = make();
    await expect(s.revoke(`${A}\n${B}`)).rejects.toThrow();
    await expect(s.revoke('')).rejects.toThrow();
    expect(await s.isRevoked(B)).toBe(false);
  });
}

describe('memory revocation store', () => {
  shared(() => createMemoryRevocationStore());
});

describe('file revocation store', () => {
  shared(() => createFileRevocationStore(join(dir, 'state')));

  it('treats a missing file as empty', async () => {
    expect(await createFileRevocationStore(join(dir, 'nope')).isRevoked(A)).toBe(false);
  });

  it('rebuilds its set from an existing file', async () => {
    await createFileRevocationStore(dir).revoke(A);
    await createFileRevocationStore(dir).revoke(B);
    const fresh = createFileRevocationStore(dir);
    expect(await fresh.isRevoked(A)).toBe(true);
    expect(await fresh.isRevoked(B)).toBe(true);
    expect(await fresh.isRevoked('c'.repeat(64))).toBe(false);
  });

  it('sees a revocation written by another store instance after construction', async () => {
    const reader = createFileRevocationStore(dir);
    expect(await reader.isRevoked(A)).toBe(false);
    await createFileRevocationStore(dir).revoke(A);
    expect(await reader.isRevoked(A)).toBe(true);
  });

  it('rejects (fails closed) when the file cannot be read', async () => {
    await mkdir(join(dir, REVOCATION_FILE_NAME));
    await expect(createFileRevocationStore(dir).isRevoked(A)).rejects.toThrow();
  });

  it('keeps revocations when an existing file uses Windows line endings', async () => {
    const store = createFileRevocationStore(dir);
    await writeFile(join(dir, REVOCATION_FILE_NAME), `\r\n${A}\r\n`, 'utf8');
    await store.revoke(B);
    expect(await store.isRevoked(A)).toBe(true);
    expect(await store.isRevoked(B)).toBe(true);
  });

  it('ignores blank lines in an existing file', async () => {
    await writeFile(join(dir, REVOCATION_FILE_NAME), `\n${A}\n\n`, 'utf8');
    expect(await createFileRevocationStore(dir).isRevoked(A)).toBe(true);
  });
});
