import { mkdtemp, readFile, readdir, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebhookStoreError, createLocalWebhookStore } from '../../src/webhooks/local-store.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-wh-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const input = { url: 'https://example.com/hook', format: 'generic', subscribedTypes: ['call_denied'] } as const;
const file = () => path.join(dir, '.uninvited', 'webhooks.json');

describe('local webhook store', () => {
  it('waits for an existing disk transaction before changing definitions', async () => {
    const store = createLocalWebhookStore({ baseDir: dir });
    const { webhook } = await store.create(input);
    const transaction = `${file()}.lock`;
    await mkdir(transaction);
    const disable = store.markDisabled(webhook.id, 1234);
    try {
      await new Promise(resolve => setTimeout(resolve, 100));
      expect((await store.list())[0]?.disabledAtMs).toBeUndefined();
    } finally {
      const { rmdir } = await import('node:fs/promises');
      await rmdir(transaction);
      await disable;
    }
    expect((await store.list())[0]?.disabledAtMs).toBe(1234);
  });
  it('lists nothing when no file exists', async () => {
    expect(await createLocalWebhookStore({ baseDir: dir }).list()).toEqual([]);
  });

  it('returns the secret only from create; list omits it', async () => {
    const store = createLocalWebhookStore({ baseDir: dir });
    const created = await store.create(input);
    expect(created.secret.length).toBeGreaterThan(20);
    expect(JSON.stringify(created.webhook)).not.toContain(created.secret);
    const views = await store.list();
    expect(views).toHaveLength(1);
    expect(JSON.stringify(views)).not.toContain(created.secret);
    expect('secretSealed' in views[0]!).toBe(false);
    const defs = await store.listDefinitions();
    expect(defs[0]?.secretSealed).toBe(created.secret);
  });

  it('removes a webhook and reports a missing id as false', async () => {
    const store = createLocalWebhookStore({ baseDir: dir });
    const { webhook } = await store.create(input);
    expect(await store.remove('0'.repeat(32))).toBe(false);
    expect(await store.remove(webhook.id)).toBe(true);
    expect(await store.list()).toEqual([]);
  });

  it('enforces the count bound', async () => {
    const store = createLocalWebhookStore({ baseDir: dir, maxWebhooks: 2 });
    await store.create(input);
    await store.create(input);
    await expect(store.create(input)).rejects.toMatchObject({ code: 'limit' });
    expect(await store.list()).toHaveLength(2);
  });

  it('keeps the count bound under concurrent creates', async () => {
    const store = createLocalWebhookStore({ baseDir: dir, maxWebhooks: 3 });
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => store.create(input)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'limit' });
    expect(await store.list()).toHaveLength(3);
  });

  it('rejects an unreadable file instead of returning an empty list', async () => {
    await mkdir(path.dirname(file()), { recursive: true });
    for (const bad of ['{not json', '{"version":2,"webhooks":[]}', '{"version":1,"webhooks":[{"id":"x"}]}']) {
      await writeFile(file(), bad);
      const store = createLocalWebhookStore({ baseDir: dir });
      await expect(store.list()).rejects.toBeInstanceOf(WebhookStoreError);
      await expect(store.create(input)).rejects.toMatchObject({ code: 'unreadable' });
    }
    expect(await readFile(file(), 'utf8')).toContain('"id":"x"');
  });

  it('rejects invalid input and creates nothing', async () => {
    const store = createLocalWebhookStore({ baseDir: dir });
    await expect(store.create({ ...input, url: '' })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(store.create({ ...input, format: 'x' as never })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await store.list()).toEqual([]);
  });

  it('keeps the old file and leaves no temp file when rename fails', async () => {
    const good = createLocalWebhookStore({ baseDir: dir });
    const first = await good.create(input);
    const failing = createLocalWebhookStore({
      baseDir: dir,
      rename: async () => {
        throw Object.assign(new Error('boom'), { code: 'EIO' });
      },
    });
    await expect(failing.create(input)).rejects.toMatchObject({ code: 'write_failed' });
    expect((await good.list()).map((w) => w.id)).toEqual([first.webhook.id]);
    expect((await readdir(path.dirname(file()))).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('retries a transient rename error', async () => {
    let calls = 0;
    const { rename } = await import('node:fs/promises');
    const store = createLocalWebhookStore({
      baseDir: dir,
      rename: async (a, b) => {
        if (calls++ === 0) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        await rename(a, b);
      },
    });
    await store.create(input);
    expect(calls).toBe(2);
    expect(await store.list()).toHaveLength(1);
  });

  it('restricts the temp file before writing and applies owner-only mode on POSIX', async () => {
    const restricted: string[] = [];
    const store = createLocalWebhookStore({
      baseDir: dir,
      restrict: async (f) => {
        restricted.push(f);
        expect((await stat(f)).size).toBe(0);
      },
    });
    await store.create(input);
    expect(restricted).toHaveLength(1);
    const real = createLocalWebhookStore({ baseDir: dir });
    await real.create(input);
    if (process.platform !== 'win32') expect((await stat(file())).mode & 0o777).toBe(0o600);
  });
});
