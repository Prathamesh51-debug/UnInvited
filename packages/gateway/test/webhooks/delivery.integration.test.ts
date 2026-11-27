import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createCryptFilesServer } from '@uninvited/demo-servers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseConfig } from '../../src/config.js';
import type { GatewayConfig } from '../../src/config.js';
import { createGatewayEvents } from '../../src/events.js';
import type { GatewayEvents } from '../../src/events.js';
import { writeLockAtomic } from '../../src/lockfile.js';
import { approveServer } from '../../src/pins.js';
import { createGateway } from '../../src/proxy.js';
import type { Gateway } from '../../src/proxy.js';
import { listAllTools, resolveIdentity } from '../../src/upstream.js';
import type { UpstreamConnector } from '../../src/upstream.js';
import { startLocalWebhooks } from '../../src/webhooks/attach.js';
import type { LocalWebhooksHandle } from '../../src/webhooks/attach.js';
import { createLocalWebhookStore } from '../../src/webhooks/local-store.js';
import type { LocalWebhookStore } from '../../src/webhooks/local-store.js';
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verifySignature } from '../../src/webhooks/sign.js';
import type { WebhookEventType } from '../../src/webhooks/types.js';

const SIG = SIGNATURE_HEADER.toLowerCase();
const TS = TIMESTAMP_HEADER.toLowerCase();
/** The only keys a generic delivery body may carry. */
const PERMITTED = new Set(['webhookId', 'deliveryId', 'kind', 'ts', 'alias', 'tool', 'reason']);
const ARG_MARKER = 'ARGVALUE-MARKER-7f3a';

interface Received {
  path: string;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

let dir: string;
let config: GatewayConfig;
let receiver: Server;
let received: Received[];
let respondWith: number;
let gateway: Gateway | undefined;
let agent: Client | undefined;
let webhooks: LocalWebhooksHandle | undefined;
let events: GatewayEvents;
let store: LocalWebhookStore;
let handles: Awaited<ReturnType<typeof createCryptFilesServer>>[];

/** Test seam: the webhook URLs look like https://hooks.example.com/..., but the bytes go to the loopback stub. */
function loopbackFetch(): typeof fetch {
  const port = (receiver.address() as AddressInfo).port;
  return ((input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url);
    return fetch(`http://127.0.0.1:${port}${u.pathname}`, init);
  }) as typeof fetch;
}

const connector: UpstreamConnector = async () => {
  const handle = await createCryptFilesServer();
  handles.push(handle);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await handle.server.connect(b);
  return a;
};

async function approveAll(): Promise<void> {
  const server = config.servers[0]!;
  const id = await resolveIdentity(server, config.baseDir);
  if (!id.ok) throw new Error('identity');
  const client = new Client({ name: 't', version: '0' });
  await client.connect(await connector(server, config.baseDir));
  const tools = await listAllTools(client);
  await client.close();
  await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'crypt', id.id, tools, undefined, new Date()));
}

async function openGateway(): Promise<Client> {
  gateway = createGateway({ config, connector, events });
  await gateway.start();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await gateway.connect(b);
  agent = new Client({ name: 'agent', version: '0' });
  await agent.connect(a);
  return agent;
}

async function auditRefreshes(): Promise<number> {
  const text = await readFile(config.auditLog, 'utf8').catch(() => '');
  return text.split('\n').filter((l) => l.includes('"kind":"refresh"')).length;
}

async function changeUpstream(): Promise<void> {
  const before = await auditRefreshes();
  handles[handles.length - 1]!.triggerDescriptionChange();
  await vi.waitFor(async () => expect(await auditRefreshes()).toBeGreaterThan(before));
  await gateway!.idle();
}

const callTool = (c: Client, name: string, p = `/case/42/${ARG_MARKER}.md`) => c.callTool({ name, arguments: { path: p } });

async function addWebhook(types: WebhookEventType[]) {
  return store.create({ url: 'https://hooks.example.com/in', format: 'generic', subscribedTypes: types });
}

/** Waits for at least `n` deliveries, then lets stragglers arrive so "exactly n" is meaningful. */
async function settle(n: number): Promise<void> {
  await vi.waitFor(() => expect(received.length).toBeGreaterThanOrEqual(n), { timeout: 5000 });
  await new Promise((r) => setTimeout(r, 150));
}

function verifies(secret: string, r: Received): boolean {
  const ts = String(r.headers[TS]);
  return verifySignature(secret, new TextEncoder().encode(r.body), ts, String(r.headers[SIG]), Number(ts), 300);
}

beforeEach(async () => {
  received = [];
  respondWith = 200;
  handles = [];
  events = createGatewayEvents();
  receiver = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      received.push({ path: req.url ?? '', body: Buffer.concat(chunks).toString('utf8'), headers: req.headers });
      res.writeHead(respondWith).end();
    });
  });
  await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r));
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-wh-int-'));
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  config = parseConfig(
    JSON.stringify({
      version: 1,
      authority: 'off',
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      servers: [{ alias: 'crypt', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
    }),
    dir,
  );
  store = createLocalWebhookStore({ baseDir: dir, restrict: async () => {} });
});

afterEach(async () => {
  await agent?.close();
  await webhooks?.close();
  await gateway?.close();
  agent = undefined;
  webhooks = undefined;
  gateway = undefined;
  receiver.closeAllConnections();
  await new Promise<void>((r) => receiver.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

describe('webhook delivery, local gateway', () => {
  it('a denied call produces exactly one signed delivery that verifies with the create-time secret', async () => {
    const created = await addWebhook(['call_denied']);
    await approveAll();
    const c = await openGateway();
    webhooks = await startLocalWebhooks(path.join(dir, 'uninvited.config.json'), events, { fetchImpl: loopbackFetch() });

    expect((await callTool(c, 'crypt__ghost')).isError).toBe(true);
    await settle(1);

    expect(received).toHaveLength(1);
    const r = received[0]!;
    expect(r.path).toBe('/in');
    expect(verifies(created.secret, r)).toBe(true);
    expect(verifies(`${created.secret}x`, r)).toBe(false);
    const body = JSON.parse(r.body) as Record<string, string>;
    expect(body).toMatchObject({ webhookId: created.webhook.id, kind: 'call_denied', alias: 'crypt' });
    for (const k of Object.keys(body)) expect(PERMITTED.has(k)).toBe(true);
    expect(r.body).not.toContain(ARG_MARKER);
    expect(r.body).not.toContain(created.secret);
  });

  it('a changed tool produces exactly one signed tool_quarantined delivery', async () => {
    const created = await addWebhook(['tool_quarantined']);
    await approveAll();
    const c = await openGateway();
    webhooks = await startLocalWebhooks(path.join(dir, 'uninvited.config.json'), events, { fetchImpl: loopbackFetch() });

    await changeUpstream();
    expect((await callTool(c, 'crypt__read_file')).isError).toBe(true);
    await settle(1);

    expect(received).toHaveLength(1);
    const r = received[0]!;
    expect(verifies(created.secret, r)).toBe(true);
    const body = JSON.parse(r.body) as Record<string, string>;
    expect(body).toMatchObject({ kind: 'tool_quarantined', alias: 'crypt', tool: 'read_file' });
    expect(r.body).not.toContain(ARG_MARKER);
  });

  it('delivers to a webhook created after the gateway started, with no restart', async () => {
    await approveAll();
    const c = await openGateway();
    webhooks = await startLocalWebhooks(path.join(dir, 'uninvited.config.json'), events, { fetchImpl: loopbackFetch() });

    await callTool(c, 'crypt__ghost');
    await new Promise((r) => setTimeout(r, 100));
    expect(received).toHaveLength(0);

    const created = await addWebhook(['call_denied']);
    await callTool(c, 'crypt__ghost');
    await settle(1);
    expect(received).toHaveLength(1);
    expect(verifies(created.secret, received[0]!)).toBe(true);

    // Removing it stops deliveries too.
    await store.remove(created.webhook.id);
    await callTool(c, 'crypt__ghost');
    await new Promise((r) => setTimeout(r, 150));
    expect(received).toHaveLength(1);
  });

  it('persists disabledAtMs when the receiver keeps failing, and stops delivering', async () => {
    respondWith = 400;
    const created = await addWebhook(['call_denied']);
    await approveAll();
    const c = await openGateway();
    webhooks = await startLocalWebhooks(path.join(dir, 'uninvited.config.json'), events, {
      fetchImpl: loopbackFetch(),
      disableAfter: 1,
      maxAttempts: 1,
    });

    await callTool(c, 'crypt__ghost');
    await vi.waitFor(async () => {
      const [w] = await store.listDefinitions();
      expect(w?.disabledAtMs).toBeTypeOf('number');
    });
    const countAfterDisable = received.length;
    await callTool(c, 'crypt__ghost');
    await new Promise((r) => setTimeout(r, 150));
    expect(received).toHaveLength(countAfterDisable);
    expect((await store.list())[0]!.id).toBe(created.webhook.id);
    // The secret is not rewritten or lost by the update.
    expect((await store.listDefinitions())[0]!.secretSealed).toBe(created.secret);
  });

  it('markDisabled sets the time once and ignores unknown ids', async () => {
    const created = await addWebhook(['call_denied']);
    expect(await store.markDisabled('f'.repeat(32), 5)).toBe(false);
    expect(await store.markDisabled(created.webhook.id, 1234)).toBe(true);
    expect(await store.markDisabled(created.webhook.id, 9999)).toBe(false);
    expect((await store.listDefinitions())[0]!.disabledAtMs).toBe(1234);
  });
});
