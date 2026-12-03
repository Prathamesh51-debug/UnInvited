import { describe, expect, it } from 'vitest';
import { hashWorkspaceKey, deriveSubkeys, newWorkspaceKey, open, seal, verifyWorkspaceKey } from '../../src/hosted/crypto.js';
import { WebhookQuotaError, type NewWorkspace, type RegistryRow, type WorkspaceStore } from '../../src/hosted/store.js';
import type { WebhookDefinition } from '../../src/webhooks/types.js';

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

const wh = (id: string, over: Partial<WebhookDefinition> = {}): WebhookDefinition => ({
  id, url: 'https://example.com/h', format: 'generic', subscribedTypes: ['tool_changed'], secretSealed: 'sealed', createdAtMs: 1, ...over,
});

export type StoreFactory = (opts?: { auditRows?: number; maxWebhooks?: number }) => WorkspaceStore;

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

  it('webhooks: isolated per workspace, listed in insertion order, copies returned', async () => {
    const s = make();
    await s.create(newRec('a').rec, 5);
    await s.create(newRec('b').rec, 5);
    const a = s.scope('a').webhooks;
    const b = s.scope('b').webhooks;
    await a.put(wh('w2'));
    await a.put(wh('w1', { disabledAtMs: 9, subscribedTypes: ['call_denied', 'tool_quarantined'] }));
    expect(await a.list()).toEqual([wh('w2'), wh('w1', { disabledAtMs: 9, subscribedTypes: ['call_denied', 'tool_quarantined'] })]);
    expect(await a.count()).toBe(2);
    expect(await b.list()).toEqual([]);
    expect(await b.count()).toBe(0);
    await b.put(wh('w2', { url: 'https://example.org/b' }));
    await b.remove('w1');
    expect((await a.list()).map((w) => w.url)).toEqual(['https://example.com/h', 'https://example.com/h']);
    expect(await a.count()).toBe(2);
    (await a.list())[0]!.url = 'mutated';
    expect((await a.list())[0]?.url).toBe('https://example.com/h');
    await a.remove('w2');
    await a.remove('missing');
    expect((await a.list()).map((w) => w.id)).toEqual(['w1']);
    expect((await b.list()).map((w) => w.id)).toEqual(['w2']);
  });

  it('webhooks: quota applies to new ids only and replacing keeps the position', async () => {
    const s = make({ maxWebhooks: 2 });
    await s.create(newRec('a').rec, 5);
    await s.create(newRec('b').rec, 5);
    const a = s.scope('a').webhooks;
    expect(a.limit).toBe(2);
    await a.put(wh('x'));
    await a.put(wh('y'));
    await expect(a.put(wh('z'))).rejects.toBeInstanceOf(WebhookQuotaError);
    await a.put(wh('x', { url: 'https://example.org/new' }));
    expect((await a.list()).map((w) => [w.id, w.url])).toEqual([['x', 'https://example.org/new'], ['y', 'https://example.com/h']]);
    expect(await a.count()).toBe(2);
    await s.scope('b').webhooks.put(wh('x'));
    await a.remove('x');
    await a.put(wh('z'));
    expect((await a.list()).map((w) => w.id)).toEqual(['y', 'z']);
  });

  it('webhooks: disabling updates only active rows and never restores a removed row', async () => {
    const s = make();
    await s.create(newRec('a').rec, 5);
    const w = s.scope('a').webhooks;
    await w.put(wh('one'));
    await w.put(wh('two'));
    await w.markDisabled('one', 100);
    await w.markDisabled('one', 200);
    await w.remove('two');
    await w.markDisabled('two', 300);
    expect(await w.list()).toEqual([wh('one', { disabledAtMs: 100 })]);
  });

  it('webhooks: reject NUL and an empty id without changing state', async () => {
    const s = make();
    await s.create(newRec('a').rec, 5);
    const w = s.scope('a').webhooks;
    await w.put(wh('keep'));
    await expect(w.put(wh('', {}))).rejects.toThrow();
    await expect(w.put(wh('n\u0000'))).rejects.toThrow();
    await expect(w.put(wh('n', { url: 'https://x\u0000y' }))).rejects.toThrow();
    await expect(w.put(wh('n', { secretSealed: 'a\u0000' }))).rejects.toThrow();
    await expect(w.remove('k\u0000')).rejects.toThrow();
    expect((await w.list()).map((x) => x.id)).toEqual(['keep']);
    expect(await w.count()).toBe(1);
  });

  it('webhooks: fail closed after delete, idle expiry, and close; delete cascades', async () => {
    const s = make();
    await s.create(newRec('a', 100).rec, 5);
    await s.create(newRec('old', 100).rec, 5);
    await s.create(newRec('c').rec, 5);
    await s.scope('a').touch(900);
    await s.scope('a').webhooks.put(wh('w'));
    await s.scope('old').webhooks.put(wh('w'));
    await s.scope('c').webhooks.put(wh('w'));
    const gone = async (h: ReturnType<WorkspaceStore['scope']>): Promise<void> => {
      await expect(h.webhooks.list()).rejects.toThrow();
      await expect(h.webhooks.put(wh('n'))).rejects.toThrow();
      await expect(h.webhooks.remove('w')).rejects.toThrow();
      await expect(h.webhooks.count()).rejects.toThrow();
    };
    const dOld = s.scope('old');
    expect(await s.expireIdle(500)).toBe(1);
    await gone(dOld);
    const dA = s.scope('a');
    await dA.delete();
    await gone(dA);
    // A re-created workspace with a deleted id starts empty.
    await s.create(newRec('a').rec, 5);
    expect(await s.scope('a').webhooks.list()).toEqual([]);
    expect((await s.scope('c').webhooks.list()).map((x) => x.id)).toEqual(['w']);
    const dC = s.scope('c');
    await s.close();
    await expect(dC.webhooks.list()).rejects.toThrow();
    await expect(dC.webhooks.put(wh('n'))).rejects.toThrow();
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
