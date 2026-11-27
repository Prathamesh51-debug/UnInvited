// Hosted end to end for human approval: two workspaces over /mcp/:id and /api/ws/*, driven with the real
// hosted client modules from the dashboard package. Spec human-approval, task 7.2.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthority } from '@uninvited/authority';
import { createMemoryWorkspaceStore } from '@uninvited/gateway/hosted';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApprovalsApi } from '../../../dashboard/src/console/approvalsApi.js';
import { createConsoleApi } from '../../../dashboard/src/console/consoleApi.js';
import { createDemoApi, createHostedApi, HOSTED_ROUTES } from '../../../dashboard/src/console/hosted/hostedApi.js';
import { createApp } from '../../src/app.js';
import type { App } from '../../src/app.js';
import { loadServerConfig } from '../../src/config.js';
import { createDemoUpstream } from '../../src/hosted/demo.js';
import { createRegistry, randomSandboxId } from '../../src/registry.js';
import type { Registry } from '../../src/registry.js';

let dir: string;
let app: App;
let registry: Registry;
let base: string;

const toServer: typeof fetch = (input, init) => fetch(`${base}${String(input)}`, init);
const PATH_VALUE = '/case/42/notes.md';

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hosted-approvals-'));
  const dist = join(dir, 'dist');
  await mkdir(dist, { recursive: true });
  await mkdir(join(dir, 'sandboxes'), { recursive: true });
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>watch</title>');
  await writeFile(join(dist, 'app.html'), '<!doctype html><title>hosted</title>');
  const config = loadServerConfig({
    HOST: '127.0.0.1',
    ALLOWED_HOSTS: '127.0.0.1',
    DASHBOARD_DIST: dist,
    SANDBOX_DIR: join(dir, 'sandboxes'),
    HOSTED_MODE: '1',
    UNINVITED_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
  });
  registry = createRegistry({
    baseDir: join(dir, 'sandboxes'),
    maxSandboxes: 5,
    ttlMs: 900_000,
    maxBuffered: 500,
    runTimeoutMs: 20_000,
    maxSubscribers: 5,
    now: () => Date.now(),
    newId: randomSandboxId,
    runner: async (name) => ({ scenario: name, title: name, steps: [], allowed: 0, denied: 0 }),
  });
  app = createApp({
    config,
    registry,
    scenarios: [],
    now: () => Date.now(),
    log: () => {},
    keepAliveMs: 50,
    hostedSweepMs: 0,
    hosted: { store: createMemoryWorkspaceStore(), authority: await createAuthority(), demo: createDemoUpstream() },
  });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app.close();
  await registry.close();
  await rm(dir, { recursive: true, force: true });
});

interface CallOutcome {
  ok: boolean;
  text: string;
  requestId?: string;
}

/** One JSON-RPC tools/call POST to /mcp/:id. Returns the tool result text, never throws on isError. */
async function callDemo(id: string, token: string, path: string): Promise<CallOutcome> {
  const res = await fetch(`${base}/mcp/${id}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'demo__read_file', arguments: { path } } }),
  });
  expect(res.status).toBe(200);
  const raw = await res.text();
  const payload = raw.trimStart().startsWith('{')
    ? raw
    : raw
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .join('');
  const msg = JSON.parse(payload) as { result?: { isError?: boolean; content?: { text?: string }[] } };
  const text = (msg.result?.content ?? []).map((c) => c.text ?? '').join('\n');
  const out: CallOutcome = { ok: msg.result !== undefined && msg.result.isError !== true, text };
  const m = /\(request ([A-Za-z0-9_-]+)\)/.exec(text);
  if (m?.[1] !== undefined) out.requestId = m[1];
  return out;
}

async function setup(): Promise<{ id: string; key: string; token: string }> {
  const hosted = createHostedApi(toServer);
  const { id, key } = await hosted.createWorkspace();
  const api = createConsoleApi({ session: key, base: HOSTED_ROUTES.consoleBase, fetch: toServer });
  await createDemoApi({ key, fetch: toServer }).addDemo();
  const server = (await api.listServers()).find((s) => s.alias === 'demo')!;
  await api.approveIdentity('demo', server.identityId!);
  const read = (await api.listTools('demo')).find((t) => t.name === 'read_file')!;
  await api.approveTool('demo', 'read_file', read.fingerprint);
  await api.setResourceMapping('demo', 'read_file', 'path');
  const created = await api.createInvitation({ label: 'reader', tools: ['demo__read_file'], prefixes: ['/case/42/'], expires: '1h' });
  return { id, key, token: created.token };
}

describe('hosted human approval, end to end', () => {
  it('holds a matching call, allows it once, isolates workspaces and drops a rotated key', async () => {
    const a = await setup();
    const b = await setup();
    const approvalsA = createApprovalsApi({ session: a.key, base: HOSTED_ROUTES.consoleBase, fetch: toServer });
    const approvalsB = createApprovalsApi({ session: b.key, base: HOSTED_ROUTES.consoleBase, fetch: toServer });

    // Rules go in through PUT rules; the shortest hold keeps the test fast.
    const saved = await approvalsA.setSettings({
      rules: [{ tool: 'demo/read_file', resourcePrefix: '/case/42/' }],
      holdMs: 1000,
      graceMs: 60_000,
      maxPending: 5,
    });
    expect(saved.rules).toEqual([{ tool: 'demo/read_file', resourcePrefix: '/case/42/' }]);
    expect(await approvalsA.getSettings()).toEqual(saved);
    // Workspace B has no rules, so its call is not held.
    expect((await approvalsB.getSettings()).rules).toEqual([]);
    expect((await callDemo(b.id, b.token, PATH_VALUE)).ok).toBe(true);

    // Held, then denied with approval_timeout and a request id.
    const held = await callDemo(a.id, a.token, PATH_VALUE);
    expect(held.ok).toBe(false);
    expect(held.text).toContain('no decision yet');
    expect(held.requestId).toBeDefined();
    const requestId = held.requestId!;
    expect(held.text).not.toContain(a.token);
    expect(held.text).not.toContain(PATH_VALUE);

    // The real client lists it (lapsed, still decidable); the other workspace sees nothing.
    const listed = (await approvalsA.list()).pending;
    expect(listed.map((p) => p.id)).toEqual([requestId]);
    expect(listed[0]).toMatchObject({ alias: 'demo', tool: 'read_file', state: 'lapsed', argNames: ['path'] });
    expect(JSON.stringify(listed)).not.toContain(a.token);
    expect((await approvalsB.list()).pending).toEqual([]);

    // B cannot decide A's request, and the failed attempt leaves it undecided.
    await expect(approvalsB.decide(requestId, 'allow')).rejects.toMatchObject({ status: 404, code: 'not_found' });
    expect((await approvalsA.list()).pending.map((p) => p.id)).toEqual([requestId]);

    // Allow, then the retry is forwarded once.
    const decision = await approvalsA.decide(requestId, 'allow');
    expect(decision).toEqual({ id: requestId, decision: 'allow' });
    await expect(approvalsA.decide(requestId, 'deny')).rejects.toMatchObject({ status: expect.any(Number) });
    const retry = await callDemo(a.id, a.token, PATH_VALUE);
    expect(retry.ok).toBe(true);
    expect(retry.text).not.toContain(a.token);

    // The Allow was consumed: the next identical call is held again under a new id.
    const again = await callDemo(a.id, a.token, PATH_VALUE);
    expect(again.ok).toBe(false);
    expect(again.requestId).toBeDefined();
    expect(again.requestId).not.toBe(requestId);
    const secondId = again.requestId!;

    // Rotate A's key: the old key can no longer list or decide, the new key can.
    const hosted = createHostedApi(toServer);
    const nextKey = await hosted.rotateKey(a.key);
    const oldApi = createApprovalsApi({ session: a.key, base: HOSTED_ROUTES.consoleBase, fetch: toServer });
    await expect(oldApi.decide(secondId, 'allow')).rejects.toMatchObject({ status: 401 });
    await expect(oldApi.list()).rejects.toMatchObject({ status: 401 });
    const newApi = createApprovalsApi({ session: nextKey, base: HOSTED_ROUTES.consoleBase, fetch: toServer });
    expect((await newApi.list()).pending.map((p) => p.id)).toEqual([secondId]);
    expect(await newApi.decide(secondId, 'deny')).toEqual({ id: secondId, decision: 'deny' });
    // B's key still cannot reach A's request after the rotation.
    await expect(approvalsB.decide(secondId, 'allow')).rejects.toMatchObject({ status: 404 });
  }, 60_000);
});
