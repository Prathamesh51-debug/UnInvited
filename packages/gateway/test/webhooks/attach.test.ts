import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthority } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createHostedBackend, createHostedWorkspace } from '../../src/hosted/backend.js';
import { deriveSubkeys } from '../../src/hosted/crypto.js';
import { createMemoryWorkspaceStore } from '../../src/hosted/memory-store.js';
import { createWorkspaceGateways } from '../../src/hosted/workspace-gateways.js';
import type { WorkspaceGateways } from '../../src/hosted/workspace-gateways.js';
import { createGatewayEvents } from '../../src/events.js';
import type { GatewayEvent } from '../../src/events.js';
import { attachWebhooks, startLocalWebhooks } from '../../src/webhooks/attach.js';
import { createLocalWebhookStore } from '../../src/webhooks/local-store.js';
import { verifySignature, SIGNATURE_HEADER, TIMESTAMP_HEADER } from '../../src/webhooks/sign.js';
import type { WebhookDefinition } from '../../src/webhooks/types.js';

const denied: GatewayEvent = { kind: 'call_denied', ts: '2026-01-01T00:00:00.000Z', alias: 'a', tool: 't', reason: 'tool_pending' };

interface Sent {
  url: string;
  body: string;
  headers: Record<string, string>;
}

function stubFetch(sent: Sent[], status = 200): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({
      url: String(input),
      body: new TextDecoder().decode(init?.body as Uint8Array),
      headers: init?.headers as Record<string, string>,
    });
    return new Response('', { status });
  }) as typeof fetch;
}

async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
}

const def = (over: Partial<WebhookDefinition> = {}): WebhookDefinition => ({
  id: 'a'.repeat(32),
  url: 'https://hooks.example.com/in',
  format: 'generic',
  subscribedTypes: ['call_denied'],
  secretSealed: 'whsec_x',
  createdAtMs: 0,
  ...over,
});

describe('attachWebhooks', () => {
  it('enqueues per stored webhook, stops after unsubscribe, and survives a failing list', async () => {
    const bus = createGatewayEvents();
    const seen: string[] = [];
    const dispatcher = {
      enqueue: (d: WebhookDefinition) => void seen.push(d.id),
      stats: () => ({}) as never,
      isDisabled: () => false,
      close: async () => {},
    };
    let fail = false;
    const detach = attachWebhooks(bus, async () => (fail ? Promise.reject(new Error('x')) : [def()]), dispatcher);
    bus.emit(denied);
    await until(() => seen.length === 1);
    expect(seen).toEqual(['a'.repeat(32)]);
    fail = true;
    expect(() => bus.emit(denied)).not.toThrow();
    detach();
    fail = false;
    bus.emit(denied);
    await new Promise((r) => setTimeout(r, 30));
    expect(seen).toHaveLength(1);
  });
});

describe('startLocalWebhooks', () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('attaches with no file and delivers nothing', async () => {
    dir = await mkdtemp(join(tmpdir(), 'uninvited-wh-'));
    const sent: Sent[] = [];
    const bus = createGatewayEvents();
    const h = await startLocalWebhooks(join(dir, 'c.json'), bus, { fetchImpl: stubFetch(sent) });
    bus.emit(denied);
    await new Promise((r) => setTimeout(r, 30));
    expect(sent).toHaveLength(0);
    await h.close();
  });

  it('survives an unreadable file (gateway still starts, event emit does not throw)', async () => {
    dir = await mkdtemp(join(tmpdir(), 'uninvited-wh-'));
    await import('node:fs/promises').then((fs) => fs.mkdir(join(dir!, '.uninvited')));
    await writeFile(join(dir, '.uninvited', 'webhooks.json'), 'not json');
    const bus = createGatewayEvents();
    const h = await startLocalWebhooks(join(dir, 'c.json'), bus, { fetchImpl: stubFetch([]) });
    expect(() => bus.emit(denied)).not.toThrow();
    await new Promise((r) => setTimeout(r, 30));
    await h.close();
  });

  it('does not retry a delivery after the local definition is removed', async () => {
    dir = await mkdtemp(join(tmpdir(), 'uninvited-wh-'));
    const store = createLocalWebhookStore({ baseDir: dir, restrict: async () => {} });
    const created = await store.create({
      url: 'https://hooks.example.com/in',
      format: 'generic',
      subscribedTypes: ['call_denied'],
    });
    const sent: Sent[] = [];
    const bus = createGatewayEvents();
    let retrying = false;
    let lookupComplete!: () => void;
    const checked = new Promise<void>(resolve => { lookupComplete = resolve; });
    const h = await startLocalWebhooks(join(dir, 'c.json'), bus, {
      fetchImpl: stubFetch(sent, 503),
      async sleep() {
        retrying = true;
        await store.remove(created.webhook.id);
        lookupComplete();
      },
      maxAttempts: 2,
    });
    try {
      bus.emit(denied);
      await until(() => retrying);
      expect(retrying).toBe(true);
      await checked;
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(sent).toHaveLength(1);
    } finally {
      await h.close();
    }
  });

  it('delivers a signed event through the injected fetch', async () => {
    dir = await mkdtemp(join(tmpdir(), 'uninvited-wh-'));
    const created = await createLocalWebhookStore({ baseDir: dir, restrict: async () => {} }).create({
      url: 'https://hooks.example.com/in',
      format: 'generic',
      subscribedTypes: ['call_denied'],
    });
    const sent: Sent[] = [];
    const bus = createGatewayEvents();
    const h = await startLocalWebhooks(join(dir, 'c.json'), bus, { fetchImpl: stubFetch(sent) });
    bus.emit(denied);
    await until(() => sent.length === 1);
    const s = sent[0]!;
    const ts = s.headers[TIMESTAMP_HEADER]!;
    expect(
      verifySignature(created.secret, new TextEncoder().encode(s.body), ts, s.headers[SIGNATURE_HEADER]!, Number(ts), 300),
    ).toBe(true);
    await h.close();
  });
});

describe('hosted workspace webhooks', () => {
  let authority: Authority;
  let gateways: WorkspaceGateways | undefined;
  beforeAll(async () => {
    authority = await createAuthority({});
  });
  afterEach(async () => {
    await gateways?.close();
    gateways = undefined;
  });

  it('delivers from the workspace bus with the unsealed secret, isolates workspaces, and stops on eviction', async () => {
    const keys = deriveSubkeys(randomBytes(32).toString('base64'));
    const store = createMemoryWorkspaceStore();
    const sent: Sent[] = [];
    gateways = createWorkspaceGateways({
      store,
      keys,
      authority,
      webhookFetch: stubFetch(sent),
      baseConnector: async () => {
        throw new Error('no upstream');
      },
    });
    const make = async (): Promise<string> => {
      const id = (await createHostedWorkspace({ store, keys, authority, cap: 10 }))!.id;
      return id;
    };
    const idA = await make();
    const idB = await make();
    const backend = (id: string) =>
      createHostedBackend({
        store,
        workspaceId: id,
        keys,
        authority,
        publicBaseUrl: 'https://uninvited.example.com',
        ephemeral: true,
        resolver: async () => ['93.184.216.34'],
        onChange: (w) => gateways!.invalidate(w),
      });
    const created = await backend(idA).createWebhook({
      url: 'https://hooks.example.com/in',
      format: 'generic',
      subscribedTypes: ['call_denied'],
    });
    await gateways.get(idA);
    await gateways.get(idB);

    gateways.events(idB).emit(denied);
    gateways.events(idA).emit(denied);
    await until(() => sent.length >= 1);
    await new Promise((r) => setTimeout(r, 30));
    expect(sent).toHaveLength(1);
    const s = sent[0]!;
    const ts = s.headers[TIMESTAMP_HEADER]!;
    expect(
      verifySignature(created.secret, new TextEncoder().encode(s.body), ts, s.headers[SIGNATURE_HEADER]!, Number(ts), 300),
    ).toBe(true);

    await gateways.evict(idA);
    gateways.events(idA).emit(denied);
    await new Promise((r) => setTimeout(r, 30));
    expect(sent).toHaveLength(1);
  });

  it('persists disabledAtMs when a webhook keeps failing', async () => {
    const keys = deriveSubkeys(randomBytes(32).toString('base64'));
    const store = createMemoryWorkspaceStore();
    const sent: Sent[] = [];
    gateways = createWorkspaceGateways({
      store,
      keys,
      authority,
      webhookFetch: stubFetch(sent, 400),
      webhookDispatcher: { disableAfter: 1, maxAttempts: 1 },
      baseConnector: async () => {
        throw new Error('no upstream');
      },
    });
    const id = (await createHostedWorkspace({ store, keys, authority, cap: 10 }))!.id;
    await createHostedBackend({
      store,
      workspaceId: id,
      keys,
      authority,
      publicBaseUrl: 'https://uninvited.example.com',
      ephemeral: true,
      resolver: async () => ['93.184.216.34'],
    }).createWebhook({ url: 'https://hooks.example.com/in', format: 'generic', subscribedTypes: ['call_denied'] });
    await gateways.get(id);
    gateways.events(id).emit(denied);
    await until(() => false || sent.length === 1);
    let disabled: number | undefined;
    for (let i = 0; i < 200 && disabled === undefined; i++) {
      disabled = (await store.scope(id).webhooks.list())[0]?.disabledAtMs;
      if (disabled === undefined) await new Promise((r) => setTimeout(r, 10));
    }
    expect(disabled).toBeTypeOf('number');
  });
});
