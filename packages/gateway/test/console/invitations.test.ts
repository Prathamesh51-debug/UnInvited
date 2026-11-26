import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createAuthority } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import { createInvitationService } from '../../src/console/local/invitations.js';
import { createUsageReader } from '../../src/console/local/usage.js';
import { ConsoleError } from '../../src/console/types.js';
import { createFileRevocationStore } from '../../src/revocation-store.js';
import { createFileUsageStore, createMemoryUsageStore } from '../../src/usage-store.js';
import type { UsageStore } from '../../src/usage-store.js';

let NOW = new Date('2026-12-01T12:00:00Z');
const dirs: string[] = [];
let authority: Authority;

beforeAll(async () => {
  authority = await createAuthority({ now: () => NOW });
});
afterEach(async () => {
  NOW = new Date('2026-12-01T12:00:00Z');
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), 'uninvited-console-inv-'));
  dirs.push(root);
  const keyDir = path.join(root, 'keys');
  const registryDir = path.join(root, 'console');
  const revDir = path.join(root, 'rev');
  const service = createInvitationService({
    authority,
    keyDir,
    registryDir,
    revocationStore: createFileRevocationStore(revDir),
    now: () => NOW,
  });
  return { root, keyDir, registryDir, revDir, service };
}

const BASE = { label: 'case reader', tools: ['crypt__read_file'], prefixes: ['/case/42/'], expires: '1h' };

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ConsoleError);
    return (e as ConsoleError).code;
  }
  throw new Error('expected a ConsoleError');
}

describe('invitation registry', () => {
  it('returns the token once and keeps no token text in the registry', async () => {
    const { registryDir, keyDir, service } = await setup();
    const created = await service.create(BASE);
    expect(created.token).toMatch(/^[A-Za-z0-9_=-]+$/);
    expect(created.view.status).toBe('active');
    expect(created.view.tokenKept).toBe(false);
    expect(created.view.revocationIds[0]).toMatch(/^[0-9a-f]{128}$/);

    const registryText = await readFile(path.join(registryDir, 'invitations.json'), 'utf8');
    expect(registryText).not.toContain(created.token);
    await expect(stat(path.join(registryDir, 'tokens.json'))).rejects.toThrow();

    const listed = await service.list();
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(created.token);

    // The root private key appears in no return value and no registry file.
    const rootKey = (await readFile(path.join(keyDir, 'root.key'), 'utf8')).trim();
    expect(JSON.stringify([created, listed, registryText])).not.toContain(rootKey);
  });

  it('writes tokens.json only when asked, with owner-only permissions', async () => {
    const { registryDir, service } = await setup();
    const kept = await service.create({ ...BASE, keepToken: true });
    expect(kept.view.tokenKept).toBe(true);
    const tokensPath = path.join(registryDir, 'tokens.json');
    expect(await readFile(tokensPath, 'utf8')).toContain(kept.token);
    if (process.platform !== 'win32') expect((await stat(tokensPath)).mode & 0o077).toBe(0);
    const registryText = await readFile(path.join(registryDir, 'invitations.json'), 'utf8');
    expect(registryText).not.toContain(kept.token);
  });

  it('rejects invalid input with a code and creates no registry entry', async () => {
    const { registryDir, service } = await setup();
    expect(await code(service.create({ ...BASE, expires: 'soon' }))).toBe('expiry_invalid');
    expect(await code(service.create({ ...BASE, window: '25:00-26:00' }))).toBe('window_invalid');
    expect(await code(service.create({ ...BASE, maxCalls: 0 }))).toBe('budget_invalid');
    expect(await code(service.create({ ...BASE, once: true, maxCalls: 2 }))).toBe('budget_invalid');
    expect(await code(service.create({ ...BASE, args: [{ arg: 'to' }] }))).toBe('arg_invalid');
    expect(await code(service.create({ ...BASE, prefixes: ['../etc/'] }))).toBe('prefix_invalid');
    expect(await code(service.create({ ...BASE, label: '' }))).toBe('spec_empty');
    await expect(stat(path.join(registryDir, 'invitations.json'))).rejects.toThrow();
  });

  it('narrows a kept parent by id, and an unkept parent only with its text', async () => {
    const { service } = await setup();
    const kept = await service.create({ ...BASE, keepToken: true });
    const child = await service.narrow({ parentId: kept.view.id, label: 'child', tools: ['crypt__read_file'], prefixes: ['/case/42/notes/'] });
    expect(child.view.parentId).toBe(kept.view.id);
    expect(child.view.revocationIds).toHaveLength(2);
    expect(child.view.revocationIds[0]).toBe(kept.view.revocationIds[0]);

    const plain = await service.create(BASE);
    expect(await code(service.narrow({ parentId: plain.view.id, label: 'x', prefixes: ['/case/42/a/'] }))).toBe('token_invalid');
    expect(await code(service.narrow({ parentId: plain.view.id, token: kept.token, label: 'x', prefixes: ['/case/42/a/'] }))).toBe('token_invalid');
    const ok = await service.narrow({ parentId: plain.view.id, token: plain.token, label: 'x', prefixes: ['/case/42/a/'] });
    expect(ok.token).not.toBe(plain.token);
  });

  it('revokes through the revocation store; the invitation and its descendants read revoked', async () => {
    const { revDir, service } = await setup();
    const parent = await service.create({ ...BASE, keepToken: true });
    const child = await service.narrow({ parentId: parent.view.id, label: 'child', prefixes: ['/case/42/a/'] });
    const sibling = await service.narrow({ parentId: parent.view.id, label: 'sibling', prefixes: ['/case/42/b/'] });

    const revoked = await service.revoke(child.view.id);
    expect(revoked.status).toBe('revoked');
    const file = await readFile(path.join(revDir, 'revoked.txt'), 'utf8');
    expect(file.trim()).toBe(child.view.revocationIds[1]);
    let byId = new Map((await service.list()).map((v) => [v.id, v.status]));
    expect(byId.get(parent.view.id)).toBe('active');
    expect(byId.get(sibling.view.id)).toBe('active');

    await service.revoke(parent.view.id);
    byId = new Map((await service.list()).map((v) => [v.id, v.status]));
    expect(byId.get(parent.view.id)).toBe('revoked');
    expect(byId.get(sibling.view.id)).toBe('revoked');
    expect(await code(service.revoke('nope'))).toBe('token_invalid');
  });

  it('reads expired once the clock passes the expiry', async () => {
    const { service } = await setup();
    await service.create(BASE);
    NOW = new Date('2026-12-01T14:00:00Z');
    expect((await service.list())[0]!.status).toBe('expired');
  });

  it('returns registry_unreadable for a corrupt registry and leaves it unchanged', async () => {
    const { registryDir, service } = await setup();
    await mkdir(registryDir, { recursive: true });
    const file = path.join(registryDir, 'invitations.json');
    await writeFile(file, '{"version":1,"items":[{"id":1}]}');
    expect(await code(service.list())).toBe('registry_unreadable');
    expect(await code(service.create(BASE))).toBe('registry_unreadable');
    expect(await readFile(file, 'utf8')).toBe('{"version":1,"items":[{"id":1}]}');
  });

  it('returns key_unavailable without key text when the root key is unreadable', async () => {
    const { keyDir, service } = await setup();
    await mkdir(keyDir, { recursive: true });
    await writeFile(path.join(keyDir, 'root.key'), 'not-a-key-SECRETTEXT');
    try {
      await service.create(BASE);
      throw new Error('expected failure');
    } catch (e) {
      expect(e).toBeInstanceOf(ConsoleError);
      expect((e as ConsoleError).code).toBe('key_unavailable');
      expect(String(e)).not.toContain('SECRETTEXT');
    }
  });
});

describe('usage', () => {
  it('reports stored counts for budgeted blocks without changing them', async () => {
    const { root, service } = await setup();
    const budgeted = await service.create({ ...BASE, maxCalls: 3 });
    await service.create(BASE);
    const store = createFileUsageStore(path.join(root, 'usage'));
    const rid = budgeted.view.revocationIds[budgeted.view.revocationIds.length - 1]!;
    // The budget is declared in the rule block (the last block of this token).
    await store.increment(rid);
    await store.increment(rid);
    const read = createUsageReader({ budgets: () => service.budgets(), store });
    const rows = await read();
    expect(rows).toEqual([{ invitationId: budgeted.view.id, revocationId: rid, used: 2, maxCalls: 3 }]);
    expect(await read()).toEqual(rows);
  });

  it('returns usage_unreadable when the store cannot be read', async () => {
    const { service } = await setup();
    await service.create({ ...BASE, once: true });
    const broken: UsageStore = { ...createMemoryUsageStore(), peek: () => Promise.reject(new Error('disk')) };
    expect(await code(createUsageReader({ budgets: () => service.budgets(), store: broken })())).toBe('usage_unreadable');
  });
});
