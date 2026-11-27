import { randomBytes } from 'node:crypto';
import { createAuthority } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ConsoleError } from '../../src/console/types.js';
import { createHostedBackend, createHostedWorkspace } from '../../src/hosted/backend.js';
import type { HostedBackend } from '../../src/hosted/backend.js';
import { deriveSubkeys, open } from '../../src/hosted/crypto.js';
import type { Subkeys } from '../../src/hosted/crypto.js';
import { createMemoryWorkspaceStore } from '../../src/hosted/memory-store.js';
import type { WorkspaceStore } from '../../src/hosted/store.js';

const PUBLIC_IP = '93.184.216.34';
const URL_OK = 'https://hooks.example.com/in';

let authority: Authority;
let keys: Subkeys;
let store: WorkspaceStore;
let changes: string[];
let answers: string[];

beforeAll(async () => {
  authority = await createAuthority({});
});

beforeEach(() => {
  keys = deriveSubkeys(randomBytes(32).toString('base64'));
  store = createMemoryWorkspaceStore({ maxWebhooks: 2 });
  changes = [];
  answers = [PUBLIC_IP];
});

async function workspace(): Promise<{ id: string; b: HostedBackend }> {
  const created = await createHostedWorkspace({ store, keys, authority, cap: 10 });
  const id = created!.id;
  const b = createHostedBackend({
    store,
    workspaceId: id,
    keys,
    authority,
    publicBaseUrl: 'https://uninvited.example.com',
    ephemeral: true,
    resolver: async () => answers,
    onChange: (w) => changes.push(w),
  });
  return { id, b };
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ConsoleError) return e.code;
    throw e;
  }
  return 'no error';
}

const input = { url: URL_OK, format: 'slack' as const, subscribedTypes: ['call_denied' as const] };

describe('hosted webhooks', () => {
  it('returns the secret once, seals it bound to workspace and id, and never lists it', async () => {
    const { id, b } = await workspace();
    const created = await b.createWebhook(input);
    expect(created.secret).toMatch(/^whsec_/);
    expect(created.webhook).not.toHaveProperty('secretSealed');
    expect(changes).toEqual([id]);

    const listed = await b.listWebhooks();
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(created.secret);
    expect(listed[0]).not.toHaveProperty('secretSealed');

    const [stored] = await store.scope(id).webhooks.list();
    expect(stored!.secretSealed).not.toContain(created.secret);
    const ctx = { purpose: 'webhook', workspaceId: id, label: created.webhook.id };
    expect(open(keys, ctx, stored!.secretSealed)).toBe(created.secret);
    expect(() => open(keys, { ...ctx, label: 'other' }, stored!.secretSealed)).toThrow();
    expect(() => open(keys, { ...ctx, purpose: 'hdr' }, stored!.secretSealed)).toThrow();
  });

  it('denies a reserved DNS answer without naming it, and stores nothing', async () => {
    const { id, b } = await workspace();
    answers = ['10.1.2.3'];
    try {
      await b.createWebhook(input);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConsoleError);
      expect((e as ConsoleError).code).toBe('policy_denied');
      expect(JSON.stringify(e) + String(e)).not.toContain('10.1.2.3');
    }
    expect(await store.scope(id).webhooks.count()).toBe(0);
    expect(changes).toEqual([]);
  });

  it('rejects policy-bad URLs and malformed input', async () => {
    const { b } = await workspace();
    expect(await code(b.createWebhook({ ...input, url: 'http://hooks.example.com/in' }))).toBe('policy_denied');
    expect(await code(b.createWebhook({ ...input, url: 'https://user:pw@hooks.example.com/' }))).toBe('policy_denied');
    expect(await code(b.createWebhook({ ...input, url: '' }))).toBe('invalid_input');
    expect(await code(b.createWebhook({ ...input, format: 'xml' as never }))).toBe('invalid_input');
    expect(await code(b.createWebhook({ ...input, subscribedTypes: ['nope' as never] }))).toBe('invalid_input');
  });

  it('answers too_many at the quota, and frees a slot after remove', async () => {
    const { b } = await workspace();
    await b.createWebhook(input);
    const second = await b.createWebhook(input);
    expect(await code(b.createWebhook(input))).toBe('too_many');
    await b.removeWebhook(second.webhook.id);
    expect(await code(b.createWebhook(input))).toBe('no error');
  });

  it('isolates workspaces: another workspace sees nothing and cannot remove', async () => {
    const a = await workspace();
    const other = await workspace();
    const created = await a.b.createWebhook(input);
    expect(await other.b.listWebhooks()).toEqual([]);
    expect(await code(other.b.removeWebhook(created.webhook.id))).toBe('not_found');
    expect(await a.b.listWebhooks()).toHaveLength(1);
    // The quota is per workspace.
    await other.b.createWebhook(input);
    await other.b.createWebhook(input);
    expect(await a.b.listWebhooks()).toHaveLength(1);
  });

  it('removes a webhook and reports not_found for an unknown id', async () => {
    const { id, b } = await workspace();
    const created = await b.createWebhook(input);
    changes.length = 0;
    await b.removeWebhook(created.webhook.id);
    expect(await b.listWebhooks()).toEqual([]);
    expect(changes).toEqual([id]);
    expect(await code(b.removeWebhook(created.webhook.id))).toBe('not_found');
  });
});
