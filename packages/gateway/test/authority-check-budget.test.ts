import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createAuthority, loadOrCreateRootKey } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import { createAuthorityCheck } from '../src/authority-check.js';
import { decideCall } from '../src/decision.js';
import type { CheckResult } from '../src/decision.js';
import { createFileRevocationStore, createMemoryRevocationStore } from '../src/revocation-store.js';
import type { RevocationStore } from '../src/revocation-store.js';
import { createFileUsageStore, createMemoryUsageStore } from '../src/usage-store.js';
import type { UsageStore } from '../src/usage-store.js';

const SESSION = 'session-AAAA1111';
const resources = { crypt: { read_file: { arg: 'path' } } };
const ctx = { alias: 'crypt', tool: 'read_file', args: { path: '/case/42/notes.md' } };
const identityAllow = (): CheckResult => ({ verdict: 'ALLOW', reasons: [] });
const identityDeny = (): CheckResult => ({ verdict: 'DENY', reasons: ['tool_changed'] });

let authority: Authority;
let keys: Awaited<ReturnType<typeof loadOrCreateRootKey>>;
const dirs: string[] = [];
beforeAll(async () => {
  authority = await createAuthority();
});
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});
async function tempDir(): Promise<string> {
  const d = await mkdtemp(path.join(tmpdir(), 'uninvited-budget-'));
  dirs.push(d);
  return d;
}
const root = async () => {
  keys = await loadOrCreateRootKey(authority.biscuit, await tempDir());
  return authority.invite(keys.privateKey, {
    tools: ['crypt__read_file'],
    resourcePrefixes: ['/case/42/'],
    expiresAt: new Date(Date.now() + 3_600_000),
  });
};
function checkFor(
  token: ReturnType<Authority['invite']>,
  stores: { usageStore?: UsageStore; revocationStore?: RevocationStore },
) {
  const text = authority.serialize(token);
  return createAuthorityCheck({
    authority,
    rootPublicKey: keys.publicKey,
    resources,
    getToken: () => text,
    session: SESSION,
    now: () => new Date(),
    ...stores,
  });
}
/** Runs the call through decideCall (the only place budgets are spent). */
const run = (check: ReturnType<typeof checkFor>, identity = identityAllow) => decideCall(ctx, identity, check);
async function allowedCount(check: ReturnType<typeof checkFor>, tries: number): Promise<number> {
  let n = 0;
  for (let i = 0; i < tries; i++) if ((await run(check)).verdict === 'ALLOW') n++;
  return n;
}

describe('call budgets', () => {
  it('allows exactly max_calls calls and then denies as budget_exhausted', async () => {
    const t = authority.narrow(await root(), { maxCalls: 3 });
    const check = checkFor(t, { usageStore: createMemoryUsageStore() });
    expect(await allowedCount(check, 3)).toBe(3);
    const r = await run(check);
    expect(r.verdict).toBe('DENY');
    expect(r.reasons).toEqual(['budget_exhausted']);
    expect(r.authority?.reason).toBe('budget_exhausted');
  });

  it('once allows a single call', async () => {
    const t = authority.narrow(await root(), { once: true });
    const check = checkFor(t, { usageStore: createMemoryUsageStore() });
    expect(await allowedCount(check, 4)).toBe(1);
  });

  it('children and siblings of a budgeted parent cannot exceed the parent budget', async () => {
    const parent = authority.narrow(await root(), { maxCalls: 5 });
    const usageStore = createMemoryUsageStore();
    let total = 0;
    for (let i = 0; i < 4; i++) {
      // Each child is a fresh offline narrowing, some with a larger budget of their own.
      const child = authority.narrow(parent, i % 2 === 0 ? { resourcePrefixes: ['/case/42/'] } : { maxCalls: 100 });
      total += await allowedCount(checkFor(child, { usageStore }), 4);
    }
    expect(total).toBe(5);
  });

  it('a grandchild is bounded by every ancestor budget', async () => {
    const a = authority.narrow(await root(), { maxCalls: 4 });
    const b = authority.narrow(a, { maxCalls: 2 });
    const c = authority.narrow(b, { maxCalls: 50 });
    const usageStore = createMemoryUsageStore();
    expect(await allowedCount(checkFor(c, { usageStore }), 10)).toBe(2);
    // The parent chain's remaining budget (4 - 2) is what is left for a sibling of b.
    const sibling = authority.narrow(a, { resourcePrefixes: ['/case/42/'] });
    expect(await allowedCount(checkFor(sibling, { usageStore }), 10)).toBe(2);
  });

  it('a call denied by the identity check spends nothing', async () => {
    const t = authority.narrow(await root(), { maxCalls: 1 });
    const check = checkFor(t, { usageStore: createMemoryUsageStore() });
    expect((await run(check, identityDeny)).verdict).toBe('DENY');
    expect((await run(check, identityDeny)).verdict).toBe('DENY');
    expect((await run(check)).verdict).toBe('ALLOW');
  });

  it('a call denied by one counter gives back the counts taken on the others', async () => {
    const parent = authority.narrow(await root(), { maxCalls: 3 });
    const child = authority.narrow(parent, { maxCalls: 1 });
    const usageStore = createMemoryUsageStore();
    const check = checkFor(child, { usageStore });
    expect((await run(check)).verdict).toBe('ALLOW');
    for (let i = 0; i < 5; i++) expect((await run(check)).verdict).toBe('DENY');
    // The parent's counter holds only the one allowed call, not the five denied ones.
    const ids = child.revocationIds;
    expect(await usageStore.increment(ids[1] as string)).toBe(2);
    expect(await usageStore.increment(ids[2] as string)).toBe(2);
  });

  it('works with the file store across a fresh store instance', async () => {
    const dir = await tempDir();
    const t = authority.narrow(await root(), { maxCalls: 2 });
    expect(await allowedCount(checkFor(t, { usageStore: createFileUsageStore(dir) }), 5)).toBe(2);
    expect(await allowedCount(checkFor(t, { usageStore: createFileUsageStore(dir) }), 5)).toBe(0);
  });

  it('denies when the usage store fails', async () => {
    const t = authority.narrow(await root(), { maxCalls: 3 });
    const broken: UsageStore = {
      increment: () => Promise.reject(new Error('disk')),
      release: () => Promise.resolve(),
      peek: () => Promise.resolve(0),
      reset: () => Promise.resolve(),
    };
    const r = await run(checkFor(t, { usageStore: broken }));
    expect(r.verdict).toBe('DENY');
    expect(r.reasons).toEqual(['authority_denied']);
  });

  it('a token with no budget never touches the usage store', async () => {
    const t = authority.narrow(await root(), { resourcePrefixes: ['/case/42/'] });
    const broken: UsageStore = {
      increment: () => Promise.reject(new Error('disk')),
      release: () => Promise.resolve(),
      peek: () => Promise.resolve(0),
      reset: () => Promise.resolve(),
    };
    expect(await allowedCount(checkFor(t, { usageStore: broken }), 3)).toBe(3);
  });
});

describe('revocation', () => {
  it('denies a revoked token even though Biscuit alone allows it', async () => {
    const t = authority.narrow(await root(), { resourcePrefixes: ['/case/42/'] });
    const store = createMemoryRevocationStore();
    const check = checkFor(t, { revocationStore: store });
    expect((await run(check)).verdict).toBe('ALLOW');
    await store.revoke(t.revocationId);
    const r = await run(check);
    expect(r.verdict).toBe('DENY');
    expect(r.reasons).toEqual(['token_invalid']);
  });

  it('revoking any ancestor block revokes every descendant', async () => {
    const r0 = await root();
    const parent = authority.narrow(r0, { resourcePrefixes: ['/case/42/'] });
    const child = authority.narrow(parent, { resourcePrefixes: ['/case/42/a/'] });
    const sibling = authority.narrow(parent, { resourcePrefixes: ['/case/42/'] });
    const store = createMemoryRevocationStore();
    await store.revoke(parent.revocationId);
    for (const t of [parent, child, sibling]) {
      const r = await decideCall({ ...ctx, args: { path: '/case/42/a/x' } }, identityAllow, checkFor(t, { revocationStore: store }));
      expect(r.verdict).toBe('DENY');
    }
    // The root token is not a descendant of the parent block, so it stays valid.
    expect((await run(checkFor(r0, { revocationStore: store }))).verdict).toBe('ALLOW');
  });

  it('revoking the authority block revokes the whole family', async () => {
    const r0 = await root();
    const child = authority.narrow(r0, { maxCalls: 9 });
    const store = createMemoryRevocationStore();
    await store.revoke(r0.revocationId);
    expect((await run(checkFor(child, { revocationStore: store }))).reasons).toEqual(['token_invalid']);
  });

  it('a file revocation store takes effect across instances', async () => {
    const dir = await tempDir();
    const t = authority.narrow(await root(), { maxCalls: 9 });
    await createFileRevocationStore(dir).revoke(t.revocationIds[1] as string);
    expect((await run(checkFor(t, { revocationStore: createFileRevocationStore(dir) }))).verdict).toBe('DENY');
  });

  it('a revocation store error denies the call', async () => {
    const t = authority.narrow(await root(), { maxCalls: 9 });
    const broken: RevocationStore = {
      revoke: () => Promise.resolve(),
      isRevoked: () => Promise.reject(new Error('unreadable')),
    };
    const r = await run(checkFor(t, { revocationStore: broken }));
    expect(r.verdict).toBe('DENY');
    expect(r.reasons).toEqual(['authority_error']);
  });
});
