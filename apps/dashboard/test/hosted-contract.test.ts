// @vitest-environment node
// Contract test: the real hosted client modules (hostedApi, consoleApi and liveApi with base /api/ws)
// against the real dashboard-server in hosted mode on 127.0.0.1. The UI was built against a fake API;
// this test proves the route table, methods, bodies, statuses and the live SSE frames match the server.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthority } from '@uninvited/authority';
import { createMemoryWorkspaceStore } from '@uninvited/gateway/hosted';
import type { LiveEvent } from '@uninvited/gateway/console-types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../dashboard-server/src/app.js';
import type { App } from '../../dashboard-server/src/app.js';
import { loadServerConfig } from '../../dashboard-server/src/config.js';
import { createDemoUpstream } from '../../dashboard-server/src/hosted/demo.js';
import { createRegistry, randomSandboxId } from '../../dashboard-server/src/registry.js';
import type { Registry } from '../../dashboard-server/src/registry.js';
import { ConsoleApiError, createConsoleApi } from '../src/console/consoleApi';
import { createDemoApi, createHostedApi, HOSTED_ROUTES } from '../src/console/hosted/hostedApi';
import { createLiveApi } from '../src/console/liveApi';

let dir: string;
let app: App;
let registry: Registry;
let base: string;

/** The browser calls relative paths; the test resolves them against the real server. */
const toServer: typeof fetch = (input, init) => fetch(`${base}${String(input)}`, init);

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hosted-contract-'));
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
    // A fixed test-only master key; it never leaves this process.
    UNINVITED_MASTER_KEY: Buffer.alloc(32, 9).toString('base64'),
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

/**
 * One JSON-RPC POST to the stateless gateway at /mcp/:id, the way an MCP client sends it (the
 * dashboard package has no MCP SDK dependency). Returns true when the tool answered without error.
 */
async function callDemo(id: string, token: string, path: string): Promise<boolean> {
  const res = await fetch(`${base}/mcp/${id}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'demo__read_file', arguments: { path } } }),
  });
  expect(res.status).toBe(200);
  const text = await res.text();
  const payload = text.trimStart().startsWith('{')
    ? text
    : text
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .join('');
  const msg = JSON.parse(payload) as { result?: { isError?: boolean }; error?: unknown };
  return msg.result !== undefined && msg.result.isError !== true;
}

describe('hosted client against the real hosted server', () => {
  it('runs create, info, demo, approve, map, invite, live, changeling and rotate through the client modules', async () => {
    const hosted = createHostedApi(toServer);
    expect(await hosted.status()).toEqual({ hosted: true, ephemeral: true, tracker: false });

    const { id, key } = await hosted.createWorkspace();
    expect(await hosted.checkKey(key)).toBe(true);
    expect(await hosted.checkKey(`uiw1.${id}.wrong-secret`)).toBe(false);

    let unauthorized = 0;
    const api = createConsoleApi({ session: key, base: HOSTED_ROUTES.consoleBase, fetch: toServer, onUnauthorized: () => unauthorized++ });
    const info = await api.info();
    expect(info).toMatchObject({ id, kind: 'hosted', hosted: { gatewayUrl: `${base}/mcp/${id}`, ephemeral: true } });

    const demo = createDemoApi({ key, fetch: toServer });
    await demo.addDemo();
    const server = (await api.listServers()).find((s) => s.alias === 'demo');
    expect(server).toMatchObject({ transport: 'http', status: 'connected' });
    await api.approveIdentity('demo', server!.identityId!);
    const read = (await api.listTools('demo')).find((t) => t.name === 'read_file')!;
    expect(read.state).toBe('new');
    expect((await api.approveTool('demo', 'read_file', read.fingerprint)).state).toBe('approved');
    expect(await api.setResourceMapping('demo', 'read_file', 'path')).toEqual({ alias: 'demo', tool: 'read_file', arg: 'path' });

    const created = await api.createInvitation({ label: 'reader', tools: ['demo__read_file'], prefixes: ['/case/42/'], expires: '1h' });
    expect(created.token).not.toBe('');
    expect((await api.listInvitations()).map((v) => v.id)).toContain(created.view.id);
    const entries = await api.connectEntries();
    expect(entries.stdio).toBeUndefined();

    // Live: open the stream through liveApi, make an allowed call at /mcp/:id, and wait for its event.
    const live = createLiveApi({ session: key, base: HOSTED_ROUTES.consoleBase, fetch: toServer });
    const events: LiveEvent[] = [];
    const abort = new AbortController();
    let opened!: () => void;
    const open = new Promise<void>((r) => (opened = r));
    let seen!: () => void;
    const gotCall = new Promise<void>((r) => (seen = r));
    const streaming = live
      .stream(
        (e) => {
          events.push(e);
          if (e.kind === 'call_allowed' && e.tool === 'read_file') seen();
        },
        opened,
        abort.signal,
      )
      .catch((err: unknown) => {
        if (!abort.signal.aborted) throw err;
      });
    await open;
    expect(await callDemo(id, created.token, '/case/42/notes.md')).toBe(true);
    await gotCall;
    abort.abort();
    await streaming;
    const allowed = events.find((e) => e.kind === 'call_allowed')!;
    expect(allowed).toMatchObject({ alias: 'demo', tool: 'read_file' });
    expect(Object.keys(allowed).every((k) => ['kind', 'ts', 'alias', 'tool', 'reason'].includes(k))).toBe(true);
    expect(JSON.stringify(events)).not.toContain(created.token);

    // Changeling: the changed description changes the server identity ("Not who you invited"), so the
    // identity check fails, the tool is quarantined, and the gateway stops forwarding it.
    await demo.setChangeling(true);
    expect((await api.listServers()).find((s) => s.alias === 'demo')!.status).toBe('identity_changed');
    expect((await api.listTools('demo')).find((t) => t.name === 'read_file')!.state).toBe('quarantined');
    expect(await callDemo(id, created.token, '/case/42/notes.md')).toBe(false);
    // Quarantine is sticky: switching the changeling off is not enough, the identity must be approved again.
    await demo.setChangeling(false);
    expect((await api.listTools('demo')).find((t) => t.name === 'read_file')!.state).toBe('quarantined');
    expect(await callDemo(id, created.token, '/case/42/notes.md')).toBe(false);
    const restored = (await api.listServers()).find((s) => s.alias === 'demo')!;
    await api.approveIdentity('demo', restored.identityId!);
    expect((await api.listTools('demo')).find((t) => t.name === 'read_file')!.state).toBe('approved');
    expect(await callDemo(id, created.token, '/case/42/notes.md')).toBe(true);

    // Rotation: the new key works, the old one is refused.
    const next = await hosted.rotateKey(key);
    expect(next).not.toBe(key);
    expect(await hosted.checkKey(next)).toBe(true);
    expect(await hosted.checkKey(key)).toBe(false);
    expect(unauthorized).toBe(0);
    await expect(api.info()).rejects.toMatchObject({ status: 401 });
    await expect(api.info()).rejects.toBeInstanceOf(ConsoleApiError);
    expect(unauthorized).toBe(2);
  }, 60_000);
});
