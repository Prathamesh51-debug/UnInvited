import { describe, expect, it } from 'vitest';
import { hashWorkspaceKey, deriveSubkeys, newWorkspaceKey, open, seal, verifyWorkspaceKey } from '../../src/hosted/crypto.js';
import type { NewWorkspace, RegistryRow, WorkspaceStore } from '../../src/hosted/store.js';

const keys = deriveSubkeys(Buffer.alloc(32, 7).toString('base64'));

function newRec(id = newWorkspaceKey().id, createdAtMs = 1000): { rec: NewWorkspace; secret: string } {
  const k = newWorkspaceKey();
  // Use the generated id for sealing only when it is a valid seal context (non-empty, no '|').
  // For bad ids passed in contract tests the sealedRootKey is a dummy; the store rejects before it's read.
  const sealId = id === '' || id.includes('|') ? 'placeholder' : id;
  return {
    secret: k.secret,
    rec: {
      id,
      keyHash: hashWorkspaceKey(keys, k.secret),
      sealedRootKey: seal(keys, { purpose: 'rootkey', workspaceId: sealId }, 'root-private'),
      rootPublic: 'pub',
      session: 'sess',
      createdAtMs,
    },
  };
}

const row = (id: string): RegistryRow => ({
  id, label: id, createdAtMs: 1, expiresAtMs: 2, tools: ['a/t'], prefixes: ['/x/'], rules: { args: [] }, revocationIds: [id],
});

export type StoreFactory = (opts?: { auditRows?: number }) => WorkspaceStore;

/** Behaviour every WorkspaceStore implementation must share. */
export function runStoreContract(name: string, make: StoreFactory): void {
describe(name + ' workspace store contract', () => {
  it('stores only the hashed key and the sealed root key', async () => {
    const s = make();
    const { rec, secret } = newRec('w1');
    expect(await s.create(rec, 5)).toBe('ok');
    const found = (await s.find('w1'))!;
    expect(JSON.stringify(found)).not.toContain(secret);
    expect(JSON.stringify(found)).not.toContain('root-private');
    expect(verifyWorkspaceKey(keys, secret, found.keyHash)).toBe(true);
    expect(open(keys, { purpose: 'rootkey', workspaceId: 'w1' }, found.sealedRootKey)).toBe('root-private');
  });

  it('enforces the cap atomically under concurrent creates', async () => {
    const s = make();
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => s.create(newRec(`w${i}`).rec, 3)));
    expect(results.filter((r) => r === 'ok')).toHaveLength(3);
    expect(await s.count()).toBe(3);
  });

  it('rejects a duplicate id', async () => {
    const s = make();
    await s.create(newRec('w1').rec, 5);
    await expect(s.create(newRec('w1').rec, 5)).rejects.toThrow();
  });

  it('scopes config, lock, registry, usage, revocations, and audit per workspace', async () => {
    const s = make();
    await s.create(newRec('a').rec, 5);
    await s.create(newRec('b').rec, 5);
    const a = s.scope('a');
    const b = s.scope('b');
    await a.config.save({ servers: [{ alias: 'x', url: 'https://x', headers: {} }], resources: {} });
    await a.lock.write('lock-a');
    await a.registry.put(row('r1'));
    await a.usage.increment('k');
    await a.revocations.revoke('k');
    await a.audit.append('line');
    expect((await b.config.load()).servers).toEqual([]);
    expect(await b.lock.read()).toBeUndefined();
    expect(await b.registry.list()).toEqual([]);
    expect(await b.usage.peek('k')).toBe(0);
    expect(await b.revocations.isRevoked('k')).toBe(false);
    expect(await b.audit.recent(10)).toEqual([]);
    expect(await a.usage.peek('k')).toBe(1);
  });

  it('returns copies so callers cannot mutate stored state', async () => {
    const s = make();
    await s.create(newRec('a').rec, 5);
    const d = s.scope('a');
    const c = await d.config.load();
    c.servers.push({ alias: 'z', url: 'u', headers: {} });
    expect((await d.config.load()).servers).toEqual([]);
  });

  it('keeps only the newest audit rows, evicting oldest first', async () => {
    const s = make({ auditRows: 3 });
    await s.create(newRec('a').rec, 5);
    const d = s.scope('a');
    for (let i = 1; i <= 5; i++) await d.audit.append(`l${i}`);
    expect(await d.audit.recent(10)).toEqual(['l3', 'l4', 'l5']);
    expect(await d.audit.recent(2)).toEqual(['l4', 'l5']);
    expect(await d.audit.recent(0)).toEqual([]);
  });

  it('increments usage atomically under concurrency, per key', async () => {
    const s = make();
    await s.create(newRec('a').rec, 5);
    const d = s.scope('a');
    const got = await Promise.all(Array.from({ length: 50 }, () => d.usage.increment('k')));
    expect(new Set(got).size).toBe(50);
    expect(Math.max(...got)).toBe(50);
    expect(await d.usage.peek('other')).toBe(0);
  });

  it('expires idle workspaces and honors touch', async () => {
    const s = make();
    await s.create(newRec('old', 100).rec, 5);
    await s.create(newRec('kept', 100).rec, 5);
    await s.scope('kept').touch(900);
    expect(await s.expireIdle(500)).toBe(1);
    expect(await s.find('old')).toBeUndefined();
    expect(await s.find('kept')).toBeDefined();
  });

  it('delete removes the workspace and later handle calls reject (fail closed)', async () => {
    const s = make();
    await s.create(newRec('a').rec, 5);
    const d = s.scope('a');
    await d.delete();
    expect(await s.find('a')).toBeUndefined();
    await expect(d.usage.increment('k')).rejects.toThrow();
    await expect(d.revocations.isRevoked('k')).rejects.toThrow();
    await expect(d.config.save({ servers: [], resources: {} })).rejects.toThrow();
    expect(await s.count()).toBe(0);
  });

  it('rotates the key hash and tracks the demo flag', async () => {
    const s = make();
    await s.create(newRec('a').rec, 5);
    await s.scope('a').setKeyHash('new');
    await s.scope('a').setDemoChanged(true);
    const r = (await s.find('a'))!;
    expect(r.keyHash).toBe('new');
    expect(r.demoChanged).toBe(true);
  });

  it('fails closed after idle expiry and after close', async () => {
    const s = make();
    await s.create(newRec('old', 100).rec, 5);
    const d = s.scope('old');
    expect(await s.expireIdle(500)).toBe(1);
    await expect(d.usage.peek('k')).rejects.toThrow();
    await expect(d.audit.append('x')).rejects.toThrow();
    await s.create(newRec('b').rec, 5);
    await s.close();
    await expect(s.scope('b').lock.read()).rejects.toThrow();
    await expect(s.create(newRec('c').rec, 5)).rejects.toThrow();
  });

  it('upserts registry rows in place and rejects malformed revocation ids', async () => {
    const s = make();
    await s.create(newRec('a').rec, 5);
    const d = s.scope('a');
    await d.registry.put(row('r1'));
    await d.registry.put(row('r2'));
    await d.registry.put({ ...row('r1'), label: 'changed' });
    expect((await d.registry.list()).map((r) => [r.id, r.label])).toEqual([['r1', 'changed'], ['r2', 'r2']]);
    await expect(d.revocations.revoke('has space')).rejects.toThrow();
    await expect(d.revocations.revoke("'; DROP TABLE usage; --")).rejects.toThrow();
  });

  it('treats hostile strings as data, never as SQL', async () => {
    const s = make();
    const evil = "x'); DROP TABLE workspaces; --";
    await s.create(newRec('evil').rec, 5);
    await s.scope('evil').usage.increment(evil);
    await s.scope('evil').audit.append(evil);
    expect(await s.count()).toBe(1);
    expect(await s.scope('evil').usage.peek(evil)).toBe(1);
    expect(await s.scope('evil').audit.recent(5)).toEqual([evil]);
  });

  it('rejects ids outside the workspace id format at create and find, and never aliases them', async () => {
    const s = make();
    for (const bad of ['', 'a\u0000', 'a\u0000b', 'a b', 'a/b', '../b', "x'; --", 'x'.repeat(65)]) {
      await expect(s.create(newRec(bad).rec, 5), JSON.stringify(bad)).rejects.toThrow();
      expect(await s.find(bad)).toBeUndefined();
    }
    await s.create(newRec('a').rec, 5);
    expect(await s.find('a\u0000')).toBeUndefined();
    await expect(s.scope('a\u0000').lock.read()).rejects.toThrow();
    expect(await s.count()).toBe(1);
  });

  it('rejects NUL in every stored string, identically, without changing state', async () => {
    const s = make();
    await s.create(newRec('a').rec, 5);
    const d = s.scope('a');
    const nul = 'x\u0000y';
    await expect(s.create({ ...newRec('b').rec, keyHash: nul }, 5)).rejects.toThrow();
    await expect(d.setKeyHash(nul)).rejects.toThrow();
    await expect(d.lock.write(nul)).rejects.toThrow();
    await expect(d.audit.append(nul)).rejects.toThrow();
    await expect(d.registry.put({ ...row('r1'), label: nul })).rejects.toThrow();
    await expect(d.config.save({ servers: [{ alias: nul, url: 'u', headers: {} }], resources: {} })).rejects.toThrow();
    await expect(d.config.save({ servers: [], resources: { [nul]: {} } })).rejects.toThrow();
    await expect(d.usage.increment(nul)).rejects.toThrow();
    await expect(d.usage.peek(nul)).rejects.toThrow();
    await expect(d.revocations.revoke(nul)).rejects.toThrow();
    await expect(d.revocations.isRevoked(nul)).rejects.toThrow();
    expect(await s.count()).toBe(1);
    expect((await s.find('a'))?.keyHash).not.toBe(nul);
    expect(await d.lock.read()).toBeUndefined();
    expect(await d.audit.recent(5)).toEqual([]);
    expect(await d.registry.list()).toEqual([]);
  });

  it('releases usage with a floor of zero', async () => {
    const s = make();
    await s.create(newRec('a').rec, 5);
    const u = s.scope('a').usage;
    await u.increment('k');
    await u.increment('k');
    await u.release('k');
    expect(await u.peek('k')).toBe(1);
    await u.release('k');
    await u.release('k');
    expect(await u.peek('k')).toBe(0);
    await u.increment('k');
    await u.reset('k');
    expect(await u.peek('k')).toBe(0);
  });
});
}
