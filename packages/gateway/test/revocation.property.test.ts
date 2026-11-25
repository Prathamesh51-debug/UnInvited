import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuthority, loadOrCreateRootKey } from '@uninvited/authority';
import type { Authority, Invitation } from '@uninvited/authority';
import { createAuthorityCheck } from '../src/authority-check.js';
import { createFileRevocationStore, createMemoryRevocationStore } from '../src/revocation-store.js';
import type { RevocationStore } from '../src/revocation-store.js';

const SESSION = 'session-AAAA1111';
const resources = { crypt: { read_file: { arg: 'path' } } };
const CALL = { alias: 'crypt', tool: 'read_file', args: { path: '/case/42/notes.md' } };

let authority: Authority;
let keyDir: string;
let keys: Awaited<ReturnType<typeof loadOrCreateRootKey>>;
const tempDirs: string[] = [];

beforeAll(async () => {
  authority = await createAuthority();
  keyDir = await mkdtemp(path.join(tmpdir(), 'uninvited-revprop-keys-'));
  tempDirs.push(keyDir);
  keys = await loadOrCreateRootKey(authority.biscuit, keyDir);
});
afterAll(async () => {
  while (tempDirs.length > 0) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

function root(): Invitation {
  return authority.invite(keys.privateKey, {
    tools: ['crypt__read_file'],
    resourcePrefixes: ['/case/42/'],
    expiresAt: new Date(Date.now() + 3_600_000),
  });
}

function extend(parent: Invitation, labels: readonly string[]): Invitation {
  return labels.reduce((t, delegatedTo) => authority.narrow(t, { delegatedTo }), parent);
}

function checkerFor(store: RevocationStore) {
  return (t: Invitation) =>
    createAuthorityCheck({
      authority,
      rootPublicKey: keys.publicKey,
      resources,
      getToken: () => authority.serialize(t),
      session: SESSION,
      now: () => new Date(),
      revocationStore: store,
    })(CALL);
}

const labelArb = fc.stringMatching(/^[a-z]{1,8}$/);
const chainArb = fc.array(labelArb, { minLength: 0, maxLength: 4 });
const kindArb = fc.constantFrom('memory', 'file');

async function makeStore(kind: string): Promise<{ store: RevocationStore; reopen: () => RevocationStore }> {
  if (kind === 'memory') {
    const store = createMemoryRevocationStore();
    return { store, reopen: () => store };
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'uninvited-revprop-'));
  tempDirs.push(dir);
  return { store: createFileRevocationStore(dir), reopen: () => createFileRevocationStore(dir) };
}

describe('revocation properties', () => {
  // Feature: engine-remote-rules, Property 4: Revocation is permanent and total
  it('Property 4: revoking any block id denies the token, every descendant, and spares siblings', async () => {
    await fc.assert(
      fc.asyncProperty(
        kindArb,
        chainArb,
        fc.array(labelArb, { minLength: 0, maxLength: 3 }),
        fc.nat(),
        fc.integer({ min: 1, max: 4 }),
        async (kind, labels, extraLabels, pick, repeats) => {
          const { store, reopen } = await makeStore(kind);
          const check = checkerFor(store);
          const base = root();
          const token = extend(base, labels);
          const ids = token.revocationIds;
          expect(ids.length).toBe(labels.length + 1);
          const i = pick % ids.length;

          // Before revocation everything in the tree is allowed.
          const descendant = extend(token, ['child', ...extraLabels]);
          expect((await check(token)).verdict).toBe('ALLOW');
          expect((await check(descendant)).verdict).toBe('ALLOW');

          // A sibling of block i (i >= 1) shares blocks 0..i-1 with the token but differs at block i.
          const sibling =
            i >= 1 ? extend(extend(base, labels.slice(0, i - 1)), ['zz-sibling', ...labels.slice(i)]) : undefined;
          if (sibling !== undefined) {
            expect(sibling.revocationIds[i]).not.toBe(ids[i]);
            expect((await check(sibling)).verdict).toBe('ALLOW');
          }

          await store.revoke(ids[i]!);

          // Permanent: every later check denies, repeatedly, on the same store and on a fresh instance.
          for (const s of [store, reopen(), reopen()]) {
            const c = checkerFor(s);
            for (let n = 0; n < repeats; n++) {
              expect((await c(token)).verdict).toBe('DENY');
              expect((await c(descendant)).verdict).toBe('DENY');
              expect((await c(extend(token, ['later']))).verdict).toBe('DENY');
            }
          }

          // Siblings of a revoked child stay allowed, in the same fresh store.
          if (sibling !== undefined) {
            expect((await checkerFor(reopen())(sibling)).verdict).toBe('ALLOW');
          }
        },
      ),
    );
  }, 120_000); // the file store fsyncs every write, so many runs take a while under full-suite load

  it('Property 4: a store read error denies as authority_error', async () => {
    const failing: RevocationStore = {
      revoke: () => Promise.resolve(),
      isRevoked: () => Promise.reject(new Error('read failed')),
    };
    const r = await checkerFor(failing)(root());
    expect(r.verdict).toBe('DENY');
    expect(r.reasons).toEqual(['authority_error']);
  });
});
