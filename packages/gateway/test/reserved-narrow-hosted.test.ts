// `uninvited__narrow` in a hosted workspace gateway served through createMcpHandler (Requirements 1.1, 1.5, 1.7).
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/client';
import { McpServer, localhostAllowedHostnames } from '@modelcontextprotocol/server';
import { createAuthority } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import * as z from 'zod/v4';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHostedBackend, createHostedWorkspace } from '../src/hosted/backend.js';
import { deriveSubkeys } from '../src/hosted/crypto.js';
import type { Subkeys } from '../src/hosted/crypto.js';
import { createMemoryWorkspaceStore } from '../src/hosted/memory-store.js';
import type { WorkspaceStore } from '../src/hosted/store.js';
import { createWorkspaceGateways } from '../src/hosted/workspace-gateways.js';
import type { WorkspaceGateways } from '../src/hosted/workspace-gateways.js';
import { createMcpHandler } from '../src/http-serve.js';
import type { UpstreamConnector } from '../src/upstream.js';

const NARROW = 'uninvited__narrow';
const readCase = { name: 'stub__read_file', arguments: { path: '/case/42/notes.md' } };
const readSub = { name: 'stub__read_file', arguments: { path: '/case/42/sub/notes.md' } };

let authority: Authority;
let keys: Subkeys;
let store: WorkspaceStore;
let gateways: WorkspaceGateways;
let clients: Client[];
let http: HttpServer | undefined;
let upstreamCalls: number;

const connector: UpstreamConnector = async () => {
  const server = new McpServer({ name: 'stub', version: '0' });
  server.registerTool('read_file', { description: 'Reads a file', inputSchema: z.object({ path: z.string() }) }, async () => {
    upstreamCalls += 1;
    return { content: [{ type: 'text', text: 'ok' }] };
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.server.connect(b);
  return a as Transport;
};

beforeAll(async () => {
  authority = await createAuthority({});
});

beforeEach(() => {
  keys = deriveSubkeys(randomBytes(32).toString('base64'));
  store = createMemoryWorkspaceStore();
  clients = [];
  upstreamCalls = 0;
  gateways = createWorkspaceGateways({ store, keys, authority, baseConnector: connector });
});

afterEach(async () => {
  for (const c of clients) await c.close().catch(() => {});
  await new Promise<void>((r) => (http === undefined ? r() : (http.close(() => r()), http.closeAllConnections())));
  http = undefined;
  await gateways.close();
});

async function workspace(): Promise<{ id: string; token: string }> {
  const created = (await createHostedWorkspace({ store, keys, authority, cap: 10 }))!;
  const b = createHostedBackend({
    store,
    workspaceId: created.id,
    keys,
    authority,
    publicBaseUrl: 'https://uninvited.example.com',
    ephemeral: true,
    resolver: async () => ['93.184.216.34'],
    connector,
  });
  const added = await b.addHttpServer({ alias: 'stub', url: 'https://stub.example.com/mcp' });
  await b.approveIdentity('stub', added.identityId!);
  const tool = (await b.listTools('stub')).find((t) => t.name === 'read_file')!;
  await b.approveTool('stub', 'read_file', tool.fingerprint);
  await b.setResourceMapping('stub', 'read_file', 'path');
  const session = (await b.info()).hosted!.session;
  const inv = await b.createInvitation({ label: 'r', tools: ['stub__read_file'], prefixes: ['/case/42/'], expires: '1h', session });
  return { id: created.id, token: inv.token };
}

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

async function narrow(c: Client, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
  const res = (await c.callTool({ name: NARROW, arguments: args })) as { isError?: boolean; content?: { text?: string }[] };
  return { isError: res.isError === true, text: (res.content ?? []).map((x) => x.text ?? '').join('\n') };
}

describe('uninvited__narrow in a hosted workspace gateway', () => {
  it('is listed, and the child it mints is bound by the narrowing', async () => {
    const a = await workspace();
    const c = await connectTo(a.id, a.token);
    expect((await c.listTools()).tools.map((t) => t.name)).toEqual(expect.arrayContaining([NARROW, 'stub__read_file']));

    const res = await narrow(c, { resourcePrefixes: ['/case/42/sub/'] });
    expect(res.isError).toBe(false);
    const child = await connectTo(a.id, res.text);
    expect((await child.callTool(readSub)).isError).not.toBe(true);
    expect((await child.callTool(readCase)).isError).toBe(true);
    // Never forwarded: only the one allowed read reached the upstream.
    expect(upstreamCalls).toBe(1);
  });

  it('denies a bad request, forwards nothing, and keeps token text out of the stored audit', async () => {
    const a = await workspace();
    const c = await connectTo(a.id, a.token);
    const bad = await narrow(c, { nope: 1 });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('(authority_denied)');
    const ok = await narrow(c, { once: true });
    expect(ok.isError).toBe(false);
    expect(upstreamCalls).toBe(0);

    const lines = await store.scope(a.id).audit.recent(100);
    const narrowLines = lines.filter((l) => l.includes('"narrow"'));
    expect(narrowLines).toHaveLength(2);
    expect(lines.join('\n')).not.toContain(a.token);
    expect(lines.join('\n')).not.toContain(ok.text);
  });

  it('denies another workspace invitation as token_invalid', async () => {
    const a = await workspace();
    const b = await workspace();
    const cross = await connectTo(b.id, a.token);
    const res = await narrow(cross, { once: true });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('(token_invalid)');
  });
});
