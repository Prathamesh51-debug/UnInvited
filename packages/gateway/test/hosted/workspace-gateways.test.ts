import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/client';
import { McpServer, localhostAllowedHostnames } from '@modelcontextprotocol/server';
import { createAuthority, rootKeyFromText } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import * as z from 'zod/v4';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHostedBackend, createHostedWorkspace } from '../../src/hosted/backend.js';
import { createHostedApprovals } from '../../src/hosted/approvals.js';
import { deriveSubkeys, open } from '../../src/hosted/crypto.js';
import type { Subkeys } from '../../src/hosted/crypto.js';
import { createMemoryWorkspaceStore } from '../../src/hosted/memory-store.js';
import type { WorkspaceStore } from '../../src/hosted/store.js';
import { createWorkspaceGateways } from '../../src/hosted/workspace-gateways.js';
import type { WorkspaceGateways } from '../../src/hosted/workspace-gateways.js';
import { createMcpHandler } from '../../src/http-serve.js';
import type { UpstreamConnector } from '../../src/upstream.js';

const PUBLIC_IP = '93.184.216.34';
const readCall = { name: 'stub__read_file', arguments: { path: '/case/42/notes.md' } };

let authority: Authority;
let keys: Subkeys;
let store: WorkspaceStore;
let upstreams: Array<{ open: boolean }>;
let gateways: WorkspaceGateways;
let clients: Client[];
let http: HttpServer | undefined;

const connector: UpstreamConnector = async () => {
  const server = new McpServer({ name: 'stub', version: '0' });
  server.registerTool('read_file', { description: 'Reads a file', inputSchema: z.object({ path: z.string() }) }, async () => ({
    content: [{ type: 'text', text: 'ok' }],
  }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.server.connect(b);
  const rec = { open: true };
  upstreams.push(rec);
  server.server.onclose = () => {
    rec.open = false;
  };
  return a as Transport;
};

beforeAll(async () => {
  authority = await createAuthority({});
});

beforeEach(() => {
  keys = deriveSubkeys(randomBytes(32).toString('base64'));
  store = createMemoryWorkspaceStore();
  upstreams = [];
  clients = [];
  gateways = createWorkspaceGateways({ store, keys, authority, baseConnector: connector });
});

afterEach(async () => {
  for (const c of clients) await c.close().catch(() => {});
  await new Promise<void>((r) => (http === undefined ? r() : (http.close(() => r()), http.closeAllConnections())));
  http = undefined;
  await gateways.close();
});

/** A workspace with an approved, mapped `stub__read_file` and an invitation for `/case/42/`. */
async function workspace(s: WorkspaceStore = store, onChange?: (id: string) => void): Promise<{ id: string; token: string; session: string }> {
  const created = (await createHostedWorkspace({ store: s, keys, authority, cap: 10 }))!;
  const b = createHostedBackend({
    store: s,
    workspaceId: created.id,
    keys,
    authority,
    publicBaseUrl: 'https://uninvited.example.com',
    ephemeral: true,
    resolver: async () => [PUBLIC_IP],
    connector,
    ...(onChange === undefined ? {} : { onChange }),
  });
  const added = await b.addHttpServer({ alias: 'stub', url: 'https://stub.example.com/mcp' });
  await b.approveIdentity('stub', added.identityId!);
  const tool = (await b.listTools('stub')).find((t) => t.name === 'read_file')!;
  await b.approveTool('stub', 'read_file', tool.fingerprint);
  await b.setResourceMapping('stub', 'read_file', 'path');
  const session = (await b.info()).hosted!.session;
  const inv = await b.createInvitation({ label: 'r', tools: ['stub__read_file'], prefixes: ['/case/42/'], expires: '1h', session });
  return { id: created.id, token: inv.token, session };
}

/** Serves one workspace's cached gateway the way `/mcp/:id` will, and connects a client. */
async function connectTo(id: string, token: string): Promise<Client> {
  if (http === undefined) {
    http = createServer((req, res) => {
      const wid = /^\/mcp\/([^/]+)$/.exec(req.url ?? '')?.[1];
      void (async () => {
        const gateway = wid === undefined ? undefined : await gateways.get(wid);
        if (gateway === undefined) {
          res.writeHead(404).end();
          return;
        }
        await createMcpHandler({ gateway, allowed: localhostAllowedHostnames(), rateOk: () => true })(req, res);
      })();
    });
    await new Promise<void>((r) => http!.listen(0, '127.0.0.1', r));
  }
  const port = (http.address() as AddressInfo).port;
  const c = new Client({ name: 'agent', version: '0' });
  await c.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp/${id}`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  clients.push(c);
  return c;
}

describe('createWorkspaceGateways', () => {
  it('returns undefined for an unknown workspace', async () => {
    expect(await gateways.get('nope')).toBeUndefined();
    expect(gateways.size).toBe(0);
  });

  it('reuses the cached gateway and event bus while nothing changes', async () => {
    const a = await workspace();
    const g1 = await gateways.get(a.id);
    const g2 = await gateways.get(a.id);
    expect(g1).toBeDefined();
    expect(g2).toBe(g1);
    expect(gateways.events(a.id)).toBe(gateways.events(a.id));
    expect(gateways.size).toBe(1);
  });

  it('allows an invitation call and denies other sessions and tools through createMcpHandler', async () => {
    const a = await workspace();
    const c = await connectTo(a.id, a.token);
    expect((await c.listTools()).tools.map((t) => t.name)).toContain('stub__read_file');
    expect((await c.callTool(readCall)).isError).not.toBe(true);
    const outside = await c.callTool({ name: 'stub__read_file', arguments: { path: '/hr/salaries.csv' } });
    expect(outside.isError).toBe(true);

    // Signed by the workspace root key but bound to another session: denied by the session binding.
    const rec = (await store.find(a.id))!;
    const root = rootKeyFromText(authority.biscuit, open(keys, { purpose: 'rootkey', workspaceId: a.id }, rec.sealedRootKey));
    const other = authority.serialize(
      authority.invite(root.privateKey, {
        tools: ['stub__read_file'],
        resourcePrefixes: ['/case/42/'],
        expiresAt: new Date(Date.now() + 3600_000),
        session: 'another-session-99',
      }),
    );
    const cw = await connectTo(a.id, other);
    expect((await cw.callTool(readCall)).isError).toBe(true);
  });

  it('never shares a gateway or state between two workspaces', async () => {
    const a = await workspace();
    const b = await workspace();
    const ga = await gateways.get(a.id);
    const gb = await gateways.get(b.id);
    expect(ga).not.toBe(gb);
    expect(gateways.events(a.id)).not.toBe(gateways.events(b.id));

    const ca = await connectTo(a.id, a.token);
    const cb = await connectTo(b.id, b.token);
    expect((await ca.callTool(readCall)).isError).not.toBe(true);
    expect((await cb.callTool(readCall)).isError).not.toBe(true);

    // A's invitation is signed by A's root key: B's gateway denies it.
    const cross = await connectTo(b.id, a.token);
    expect((await cross.callTool(readCall)).isError).toBe(true);

    // Audit lines land only in the workspace that served the call.
    const auditA = await store.scope(a.id).audit.recent(100);
    const auditB = await store.scope(b.id).audit.recent(100);
    expect(auditA.length).toBeGreaterThan(0);
    expect(auditB.length).toBeGreaterThan(0);
    expect(auditA.some((l) => l.includes('"call"'))).toBe(true);
  });

  it('rebuilds after invalidate and closes the old gateway', async () => {
    const changes: string[] = [];
    gateways = createWorkspaceGateways({ store, keys, authority, baseConnector: connector });
    const a = await workspace(store, (id) => {
      changes.push(id);
      gateways.invalidate(id);
    });
    const g1 = await gateways.get(a.id);
    const oldOpen = upstreams.filter((u) => u.open);
    expect(oldOpen.length).toBeGreaterThan(0);
    const before = upstreams.length;

    gateways.invalidate(a.id);
    expect(gateways.size).toBe(0);
    const g2 = await gateways.get(a.id);
    expect(g2).not.toBe(g1);
    await new Promise((r) => setTimeout(r, 50));
    expect(upstreams.length).toBeGreaterThan(before);
    expect(oldOpen.every((u) => !u.open)).toBe(true);
    expect(upstreams.slice(before).some((u) => u.open)).toBe(true);
    expect(changes).toEqual(expect.arrayContaining([a.id]));
  });

  it('closes the least recently used gateway when the cap is exceeded', async () => {
    gateways = createWorkspaceGateways({ store, keys, authority, baseConnector: connector, maxLive: 2 });
    const a = await workspace();
    const b = await workspace();
    const c = await workspace();
    await gateways.get(a.id);
    const openAfterA = upstreams.length;
    await gateways.get(b.id);
    await gateways.get(a.id); // a is now most recent, b is the oldest
    await gateways.get(c.id);
    expect(gateways.size).toBe(2);
    await new Promise((r) => setTimeout(r, 50));
    // b's upstream (second connection) is closed; a's (first) and c's are open.
    expect(upstreams[openAfterA]!.open).toBe(false);
    expect(upstreams[openAfterA - 1]!.open).toBe(true);
    expect(upstreams.filter((u) => u.open)).toHaveLength(2);
  });

  it('closes idle gateways on sweep and on evict', async () => {
    let t = 1000;
    gateways = createWorkspaceGateways({ store, keys, authority, baseConnector: connector, idleMs: 500, clockMs: () => t });
    const a = await workspace();
    const b = await workspace();
    await gateways.get(a.id);
    t = 1400;
    await gateways.get(b.id);
    t = 1600;
    expect(await gateways.sweep()).toBe(1);
    expect(gateways.size).toBe(1);
    await gateways.evict(b.id);
    expect(gateways.size).toBe(0);
    await new Promise((r) => setTimeout(r, 50));
    expect(upstreams.filter((u) => u.open)).toHaveLength(0);
  });

  describe('approval gate wiring', () => {
    const settings = { rules: [{ tool: 'stub/read_file' }], holdMs: 5000, graceMs: 60000, maxPending: 10 };
    const portFor = (id: string) =>
      createHostedApprovals({ workspaceId: id, data: store.scope(id), store: gateways.approvals(id) }).port;
    async function waitPending(id: string): Promise<string> {
      for (let i = 0; i < 100; i++) {
        const l = await portFor(id).list();
        if (l.pending[0] !== undefined) return l.pending[0].id;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error('no pending request');
    }

    it('holds a matching call and releases it on allow; another workspace cannot decide it', async () => {
      const a = await workspace();
      const b = await workspace();
      await portFor(a.id).setSettings(settings);
      expect(gateways.approvals(a.id)).toBe(gateways.approvals(a.id));
      expect(gateways.approvals(a.id)).not.toBe(gateways.approvals(b.id));
      const c = await connectTo(a.id, a.token);
      const call = c.callTool(readCall);
      const reqId = await waitPending(a.id);

      await expect(portFor(b.id).decide(reqId, 'allow')).rejects.toMatchObject({ code: 'not_found' });
      expect((await portFor(a.id).list()).pending).toHaveLength(1);

      await portFor(a.id).decide(reqId, 'allow');
      const res = await call;
      expect(res.isError).not.toBe(true);
    });

    it('denies pending holds when the gateway is invalidated', async () => {
      const a = await workspace();
      await portFor(a.id).setSettings(settings);
      const c = await connectTo(a.id, a.token);
      const call = c.callTool(readCall);
      await waitPending(a.id);
      const before = gateways.approvals(a.id);
      gateways.invalidate(a.id);
      // Closing drains in-flight calls first, so the client receives the deny instead of a hang.
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new Error('client call hung after invalidate')), 4000);
      });
      const res = await Promise.race([call, timeout]).finally(() => clearTimeout(timer));
      expect(res.isError).toBe(true);
      // deniedText for approval_unavailable; the audit line below carries the reason code.
      expect(JSON.stringify(res.content)).toContain('approval is unavailable');
      const lines = await store.scope(a.id).audit.recent(20);
      const callLine = lines.find((l) => l.includes('"kind":"call"'))!;
      expect(callLine).toContain('"verdict":"DENY"');
      expect(callLine).toContain('approval_unavailable');
      expect((await before.list(Date.now()))).toHaveLength(0);
      expect(gateways.approvals(a.id)).not.toBe(before);
    });
  });

  it('denies the call when the usage store fails', async () => {
    const inner = createMemoryWorkspaceStore();
    const failing: WorkspaceStore = {
      ...inner,
      create: (r, cap) => inner.create(r, cap),
      find: (id) => inner.find(id),
      scope: (id) => {
        const d = inner.scope(id);
        return { ...d, usage: new Proxy({}, { get: () => () => Promise.reject(new Error('store down')) }) as typeof d.usage };
      },
    };
    // Build the workspace on the working store, then serve through the failing one.
    const a = await workspace(inner);
    const b = await (async () => {
      const bk = createHostedBackend({
        store: inner,
        workspaceId: a.id,
        keys,
        authority,
        publicBaseUrl: 'https://x.example.com',
        ephemeral: true,
        resolver: async () => [PUBLIC_IP],
        connector,
      });
      return bk.createInvitation({ label: 'b', tools: ['stub__read_file'], prefixes: ['/case/42/'], expires: '1h', maxCalls: 3, session: a.session });
    })();
    await gateways.close();
    gateways = createWorkspaceGateways({ store: failing, keys, authority, baseConnector: connector });
    const c = await connectTo(a.id, b.token);
    const res = await c.callTool(readCall);
    expect(res.isError).toBe(true);
  });
});
