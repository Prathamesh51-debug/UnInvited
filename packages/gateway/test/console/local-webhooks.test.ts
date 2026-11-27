import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLocalBackend } from '../../src/console/index.js';
import type { ConsoleBackend } from '../../src/console/index.js';
import { createLocalWebhooksPort } from '../../src/console/local/webhooks.js';
import { defaultUpstreamPolicy } from '../../src/upstream-policy.js';
import { WebhookStoreError } from '../../src/webhooks/local-store.js';
import type { LocalWebhookStore } from '../../src/webhooks/local-store.js';

let dir: string;
let backend: ConsoleBackend;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-local-webhooks-'));
  const configPath = path.join(dir, 'uninvited.config.json');
  await writeFile(configPath, JSON.stringify({ version: 1, servers: [{ alias: 'seed', transport: 'http', url: 'http://127.0.0.1:9/mcp' }] }), 'utf8');
  backend = await createLocalBackend({ configPath, keyDir: path.join(dir, 'keys') });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code);
const input = { url: 'https://example.com/hook', format: 'slack' as const, subscribedTypes: ['call_denied' as const] };

describe('LocalBackend webhooks', () => {
  it('creates once with a secret, lists without it, and removes', async () => {
    const created = await backend.createWebhook(input);
    expect(created.secret).toMatch(/^whsec_/);
    const list = await backend.listWebhooks();
    expect(list.map((w) => w.id)).toEqual([created.webhook.id]);
    expect(JSON.stringify(list)).not.toContain(created.secret);
    expect(JSON.stringify(list)).not.toContain('secretSealed');
    await backend.removeWebhook(created.webhook.id);
    expect(await backend.listWebhooks()).toEqual([]);
    expect(await code(backend.removeWebhook(created.webhook.id))).toBe('not_found');
  });

  it('rejects a policy-denied or malformed URL and stores nothing', async () => {
    expect(await code(backend.createWebhook({ ...input, url: 'http://example.com/h' }))).toBe('policy_denied');
    expect(await code(backend.createWebhook({ ...input, url: 'https://u:p@example.com/h' }))).toBe('policy_denied');
    expect(await code(backend.createWebhook({ ...input, url: 'not a url' }))).toBe('invalid_input');
    expect(await backend.listWebhooks()).toEqual([]);
    await expect(readFile(path.join(dir, '.uninvited', 'webhooks.json'), 'utf8')).rejects.toThrow();
  });

  it('maps store errors to console codes', async () => {
    const failing = (c: 'limit' | 'unreadable' | 'invalid_input' | 'write_failed'): LocalWebhookStore => ({
      list: async () => { throw new WebhookStoreError(c); },
      listDefinitions: async () => { throw new WebhookStoreError(c); },
      create: async () => { throw new WebhookStoreError(c); },
      remove: async () => { throw new WebhookStoreError(c); },
      markDisabled: async () => { throw new WebhookStoreError(c); },
      filePath: path.join(dir, '.uninvited', 'webhooks.json'),
    });
    const expected = { limit: 'too_many', unreadable: 'registry_unreadable', invalid_input: 'invalid_input', write_failed: 'registry_unreadable' } as const;
    for (const c of Object.keys(expected) as Array<keyof typeof expected>) {
      const port = createLocalWebhooksPort({ policy: defaultUpstreamPolicy(), baseDir: dir, store: failing(c) });
      expect(await code(port.create(input))).toBe(expected[c]);
      expect(await code(port.list())).toBe(expected[c]);
    }
  });
});
