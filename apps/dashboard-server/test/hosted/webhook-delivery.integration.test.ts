import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createAuthority } from '@uninvited/authority';
import { createMemoryWorkspaceStore } from '@uninvited/gateway/hosted';
import { verifySignature } from '../../../../packages/gateway/src/webhooks/sign.js';
import { loadServerConfig } from '../../src/config.js';
import { createDemoUpstream } from '../../src/hosted/demo.js';
import { startHarness } from '../helpers.js';
import type { Harness } from '../helpers.js';

// Inlined so the test reads the same header names the dispatcher sends (lowercased by node:http).
const SIG = 'x-uninvited-signature';
const TS = 'x-uninvited-timestamp';
const MASTER = Buffer.alloc(32, 9).toString('base64');
const PERMITTED = new Set(['webhookId', 'deliveryId', 'kind', 'ts', 'alias', 'tool', 'reason']);
const PATH_MARKER = 'PATHVALUE-MARKER-91c2';

interface Received {
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

let receiver: Server;
let received: Received[];
const cleanups: Array<() => Promise<void>> = [];

beforeEach(async () => {
  received = [];
  receiver = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      received.push({ body: Buffer.concat(chunks).toString('utf8'), headers: req.headers });
      res.writeHead(200).end();
    });
  });
  await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r));
});

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
  receiver.closeAllConnections();
  await new Promise<void>((r) => receiver.close(() => r()));
});

async function start(): Promise<Harness & { base: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'hosted-webhook-'));
  const dist = join(dir, 'dist');
  await mkdir(dist, { recursive: true });
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>watch</title>');
  await writeFile(join(dist, 'app.html'), '<!doctype html><title>hosted</title>');
  const config = loadServerConfig({
    HOST: '127.0.0.1',
    ALLOWED_HOSTS: '127.0.0.1',
    DASHBOARD_DIST: dist,
    SANDBOX_DIR: join(dir, 'sandboxes'),
    HOSTED_MODE: '1',
    UNINVITED_MASTER_KEY: MASTER,
  });
  const port = (receiver.address() as AddressInfo).port;
  const h = await startHarness({
    app: {
      config,
      hostedSweepMs: 0,
      hosted: {
        store: createMemoryWorkspaceStore(),
        authority: await createAuthority(),
        demo: createDemoUpstream(),
        // Test seams: the stub resolver vets webhook URLs as a public address, and the stub fetch sends
        // the bytes to the loopback receiver instead of the internet.
        resolver: async () => ['93.184.216.34'],
        webhookFetch: ((input: string | URL | Request, init?: RequestInit) => {
          const u = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url);
          return fetch(`http://127.0.0.1:${port}${u.pathname}`, init);
        }) as typeof fetch,
      },
    },
  });
  h.clock.t = Date.now();
  cleanups.push(async () => {
    await h.close();
    await rm(dir, { recursive: true, force: true });
  });
  return Object.assign(h, { base: `http://127.0.0.1:${h.port}` });
}

async function call(h: { base: string }, method: string, path: string, key: string, body?: unknown) {
  const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(h.base + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text();
  return { status: res.status, text, json: text.startsWith('{') || text.startsWith('[') ? (JSON.parse(text) as any) : undefined };
}

async function mcpCall(h: { base: string }, id: string, token: string, path: string) {
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${h.base}/mcp/${id}`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  try {
    return await client.callTool({ name: 'demo__read_file', arguments: { path } });
  } finally {
    await client.close();
  }
}

async function settle(n: number): Promise<void> {
  await vi.waitFor(() => expect(received.length).toBeGreaterThanOrEqual(n), { timeout: 5000 });
  await new Promise((r) => setTimeout(r, 200));
}

async function addWebhook(h: { base: string }, key: string, subscribedTypes: string[]) {
  const r = await call(h, 'POST', '/api/ws/webhooks', key, { url: 'https://93.184.216.34/in', format: 'generic', subscribedTypes });
  expect(r.status).toBe(201);
  return { id: r.json.webhook.id as string, secret: r.json.secret as string };
}

function verifySync(secret: string, r: Received): boolean {
  const ts = String(r.headers[TS]);
  return verifySignature(secret, new TextEncoder().encode(r.body), ts, String(r.headers[SIG]), Number(ts), 300);
}

describe('hosted webhook delivery through the dashboard server', () => {
  it('delivers one signed event for a denied call and one for a changed upstream; never token or argument text', async () => {
    const h = await start();
    const created = await fetch(`${h.base}/api/workspaces`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const { id, key } = (await created.json()) as { id: string; key: string };

    const added = await call(h, 'POST', '/api/ws/demo', key, {});
    expect(added.status).toBe(201);
    expect((await call(h, 'POST', '/api/ws/servers/demo/identity/approve', key, { expectedId: added.json.identityId })).status).toBe(204);
    const tools = await call(h, 'GET', '/api/ws/servers/demo/tools', key);
    const read = tools.json.find((t: { name: string }) => t.name === 'read_file');
    expect((await call(h, 'POST', '/api/ws/servers/demo/tools/read_file/approve', key, { expectedFingerprint: read.fingerprint })).status).toBe(200);
    expect((await call(h, 'PUT', '/api/ws/servers/demo/resources/read_file', key, { arg: 'path' })).status).toBe(200);
    const inv = await call(h, 'POST', '/api/ws/invitations', key, { label: 'reader', tools: ['demo__read_file'], prefixes: ['/case/42/'], expires: '1h' });
    const token = inv.json.token as string;

    // 1. A call outside the invitation is denied: exactly one call_denied delivery.
    const denied = await addWebhook(h, key, ['call_denied']);
    expect((await mcpCall(h, id, token, `/hr/${PATH_MARKER}.csv`)).isError).toBe(true);
    await settle(1);
    expect(received).toHaveLength(1);
    const d = received[0]!;
    expect(verifySync(denied.secret, d)).toBe(true);
    expect(verifySync(`${denied.secret}x`, d)).toBe(false);
    expect(JSON.parse(d.body)).toMatchObject({ webhookId: denied.id, kind: 'call_denied', alias: 'demo', tool: 'read_file' });

    // 2. The upstream changes under the pin (the demo flip changes the server's identity): exactly one identity_changed delivery.
    const quarantine = await addWebhook(h, key, ['identity_changed']);
    expect((await call(h, 'PUT', '/api/ws/demo/changeling', key, { changed: true })).status).toBe(204);
    const changed = await mcpCall(h, id, token, '/case/42/notes.md');
    expect(changed.isError).toBe(true);
    await settle(2);
    const forQuarantine = received.filter((r) => (JSON.parse(r.body) as { webhookId: string }).webhookId === quarantine.id);
    expect(forQuarantine).toHaveLength(1);
    expect(verifySync(quarantine.secret, forQuarantine[0]!)).toBe(true);
    expect(JSON.parse(forQuarantine[0]!.body)).toMatchObject({ kind: 'identity_changed', alias: 'demo', tool: 'read_file', reason: 'identity_mismatch' });
    // The call_denied webhook also hears the denied call, once.
    expect(received.filter((r) => (JSON.parse(r.body) as { webhookId: string }).webhookId === denied.id)).toHaveLength(2);

    // Payload hygiene across every delivery.
    for (const r of received) {
      for (const k of Object.keys(JSON.parse(r.body) as object)) expect(PERMITTED.has(k)).toBe(true);
      expect(r.body).not.toContain(token);
      expect(r.body).not.toContain(PATH_MARKER);
      expect(r.body).not.toContain('/case/42');
      expect(r.body).not.toContain(key.split('.')[2]!);
      expect(r.body).not.toContain(denied.secret);
      expect(r.body).not.toContain(quarantine.secret);
    }
  });
});
