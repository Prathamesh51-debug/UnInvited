import { describe, expect, it } from 'vitest';
import { hashWorkspaceKey, deriveSubkeys, newWorkspaceKey, open, seal, verifyWorkspaceKey } from '../../src/hosted/crypto.js';
import { createMemoryWorkspaceStore } from '../../src/hosted/memory-store.js';
import type { NewWorkspace, RegistryRow } from '../../src/hosted/store.js';

const keys = deriveSubkeys(Buffer.alloc(32, 7).toString('base64'));

function newRec(id = newWorkspaceKey().id, createdAtMs = 1000): { rec: NewWorkspace; secret: string } {
  const k = newWorkspaceKey();
  return {
    secret: k.secret,
    rec: {
      id,
      keyHash: hashWorkspaceKey(keys, k.secret),
      sealedRootKey: seal(keys, { purpose: 'rootkey', workspaceId: id }, 'root-private'),
      rootPublic: 'pub',
      session: 'sess',
      createdAtMs,
    },
  };
}

const row = (id: string): RegistryRow => ({
  id, label: id, createdAtMs: 1, expiresAtMs: 2, tools: ['a/t'], prefixes: ['/x/'], rules: { args: [] }, revocationIds: [id],
});

describe('memory workspace store', () => {
  it('stores only the hashed key and the sealed root key', async () => {
    const s = createMemoryWorkspaceStore();
    const { rec, secret } = newRec('w1');
    expect(await s.create(rec, 5)).toBe('ok');
    const found = (await s.find('w1'))!;
    expect(JSON.stringify(found)).not.toContain(secret);
    expect(JSON.stringify(found)).not.toContain('root-private');
    expect(verifyWorkspaceKey(keys, secret, found.keyHash)).toBe(true);
    expect(open(keys, { purpose: 'rootkey', workspaceId: 'w1' }, found.sealedRootKey)).toBe('root-private');
  });

  it('enforces the cap atomically under concurrent creates', async () => {
    const s = createMemoryWorkspaceStore();
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => s.create(newRec(`w${i}`).rec, 3)));
    expect(results.filter((r) => r === 'ok')).toHaveLength(3);
    expect(await s.count()).toBe(3);
  });

  it('rejects a duplicate id', async () => {
    const s = createMemoryWorkspaceStore();
    await s.create(newRec('w1').rec, 5);
    await expect(s.create(newRec('w1').rec, 5)).rejects.toThrow();
  });

  it('scopes config, lock, registry, usage, revocations, and audit per workspace', async () => {
    const s = createMemoryWorkspaceStore();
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
    const s = createMemoryWorkspaceStore();
    await s.create(newRec('a').rec, 5);
    const d = s.scope('a');
    const c = await d.config.load();
    c.servers.push({ alias: 'z', url: 'u', headers: {} });
    expect((await d.config.load()).servers).toEqual([]);
  });

  it('keeps only the newest audit rows, evicting oldest first', async () => {
    const s = createMemoryWorkspaceStore({ auditRows: 3 });
    await s.create(newRec('a').rec, 5);
    const d = s.scope('a');
    for (let i = 1; i <= 5; i++) await d.audit.append(`l${i}`);
    expect(await d.audit.recent(10)).toEqual(['l3', 'l4', 'l5']);
    expect(await d.audit.recent(2)).toEqual(['l4', 'l5']);
    expect(await d.audit.recent(0)).toEqual([]);
  });

  it('increments usage atomically under concurrency, per key', async () => {
    const s = createMemoryWorkspaceStore();
    await s.create(newRec('a').rec, 5);
    const d = s.scope('a');
    const got = await Promise.all(Array.from({ length: 50 }, () => d.usage.increment('k')));
    expect(new Set(got).size).toBe(50);
    expect(Math.max(...got)).toBe(50);
    expect(await d.usage.peek('other')).toBe(0);
  });

  it('expires idle workspaces and honors touch', async () => {
    const s = createMemoryWorkspaceStore();
    await s.create(newRec('old', 100).rec, 5);
    await s.create(newRec('kept', 100).rec, 5);
    await s.scope('kept').touch(900);
    expect(await s.expireIdle(500)).toBe(1);
    expect(await s.find('old')).toBeUndefined();
    expect(await s.find('kept')).toBeDefined();
  });

  it('delete removes the workspace and later handle calls reject (fail closed)', async () => {
    const s = createMemoryWorkspaceStore();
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
    const s = createMemoryWorkspaceStore();
    await s.create(newRec('a').rec, 5);
    await s.scope('a').setKeyHash('new');
    await s.scope('a').setDemoChanged(true);
    const r = (await s.find('a'))!;
    expect(r.keyHash).toBe('new');
    expect(r.demoChanged).toBe(true);
  });
});
