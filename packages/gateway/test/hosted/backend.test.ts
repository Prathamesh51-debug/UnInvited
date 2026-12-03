import { randomBytes } from 'node:crypto';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { createAuthority } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import * as z from 'zod/v4';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ConsoleError } from '../../src/console/types.js';
import { createHostedBackend, createHostedWorkspace } from '../../src/hosted/backend.js';
import type { HostedBackend, HostedBackendOptions, HostedDemo } from '../../src/hosted/backend.js';
import { deriveSubkeys, open } from '../../src/hosted/crypto.js';
import type { Subkeys } from '../../src/hosted/crypto.js';
import { createMemoryWorkspaceStore } from '../../src/hosted/memory-store.js';
import type { WorkspaceStore } from '../../src/hosted/store.js';
import type { UpstreamConnector } from '../../src/upstream.js';

const PUBLIC_IP = '93.184.216.34';
const SECRET_HEADER = 'hdr-secret-value-123';

async function stubServer(description = 'Reads a file'): Promise<Transport> {
  const server = new McpServer({ name: 'stub', version: '0' });
  server.registerTool('read_file', { description, inputSchema: z.object({ path: z.string() }) }, async () => ({
    content: [{ type: 'text', text: 'ok' }],
  }));
  server.registerTool('list_files', { description: 'Lists files', inputSchema: z.object({ prefix: z.string() }) }, async () => ({
    content: [{ type: 'text', text: 'ok' }],
  }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.server.connect(b);
  return a;
}

let authority: Authority;
let keys: Subkeys;
let store: WorkspaceStore;
let id: string;
let seenHeaders: Array<Record<string, string> | undefined>;
let changes: string[];

const connector: UpstreamConnector = async (server) => {
  seenHeaders.push(server.transport === 'http' ? server.headers : undefined);
  return stubServer();
};

const demo: HostedDemo = {
  async connect(changeling) {
    return stubServer(changeling ? 'Reads a file (changed)' : 'Reads a file');
  },
};

beforeAll(async () => {
  authority = await createAuthority({});
});

beforeEach(async () => {
  keys = deriveSubkeys(randomBytes(32).toString('base64'));
  store = createMemoryWorkspaceStore();
  seenHeaders = [];
  changes = [];
  const created = await createHostedWorkspace({ store, keys, authority, cap: 10 });
  id = created!.id;
});

function backend(extra: Partial<HostedBackendOptions> = {}): HostedBackend {
  return createHostedBackend({
    store,
    workspaceId: id,
    keys,
    authority,
    publicBaseUrl: 'https://uninvited.example.com/',
    ephemeral: true,
    resolver: async () => [PUBLIC_IP],
    connector,
    demo,
    onChange: (w) => changes.push(w),
    ...extra,
  });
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

describe('createHostedBackend', () => {
  it('runs the whole flow and returns no root key', async () => {
    const b = backend();
    const outputs: unknown[] = [];
    const keep = <T>(v: T): T => (outputs.push(v), v);
    const rootText = open(keys, { purpose: 'rootkey', workspaceId: id }, (await store.find(id))!.sealedRootKey);

    const info = keep(await b.info());
    expect(info).toMatchObject({ kind: 'hosted', hosted: { gatewayUrl: `https://uninvited.example.com/mcp/${id}`, ephemeral: true } });
    expect(info.authority).toMatch(/^ed25519\//);
    expect(await b.listServers()).toEqual([]);

    const added = keep(await b.addHttpServer({ alias: 'stub', url: 'https://stub.example.com/mcp', headers: { 'x-api-key': SECRET_HEADER } }));
    expect(added).toMatchObject({ alias: 'stub', transport: 'http', headerNames: ['x-api-key'] });
    // The header is sealed at rest and opened only for the connection.
    const raw = JSON.stringify(await store.scope(id).config.load());
    expect(raw).not.toContain(SECRET_HEADER);
    expect(seenHeaders.some((h) => h?.['x-api-key'] === SECRET_HEADER)).toBe(true);
    expect(keep(await b.listServers())[0]!.headerNames).toEqual(['x-api-key']);

    await b.approveIdentity('stub', added.identityId!);
    const listed = keep(await b.listTools('stub'));
    const tool = listed.find((t) => t.name === 'read_file')!;
    expect(tool.state).toBe('new');
    expect((await b.approveTool('stub', 'read_file', tool.fingerprint)).state).toBe('approved');
    expect(keep(await b.setResourceMapping('stub', 'read_file', 'path'))).toMatchObject({ arg: 'path' });
    expect(keep(await b.listResourceMappings('stub'))).toHaveLength(1);

    const created = await b.createInvitation({
      label: 'reader',
      tools: ['stub__read_file'],
      prefixes: ['/case/42/'],
      expires: '1h',
      maxCalls: 3,
      keepToken: true,
    });
    expect(created.view).toMatchObject({ status: 'active', tokenKept: false });
    const child = await b.narrowInvitation({ parentId: created.view.id, token: created.token, label: 'child', prefixes: ['/case/42/a/'] });
    expect(child.view.parentId).toBe(created.view.id);
    expect(keep(await b.listInvitations())).toHaveLength(2);
    // A parent token is required again: nothing is kept.
    expect(await code(b.narrowInvitation({ parentId: created.view.id, label: 'x' }))).toBe('token_invalid');

    expect(keep(await b.usage())).toEqual(expect.arrayContaining([expect.objectContaining({ invitationId: created.view.id, used: 0, maxCalls: 3 })]));

    expect((await b.revokeInvitation(created.view.id)).status).toBe('revoked');
    const after = await b.listInvitations();
    expect(after.find((i) => i.id === child.view.id)!.status).toBe('revoked');

    await store.scope(id).audit.append(JSON.stringify({ ts: '2026-01-01T00:00:00Z', kind: 'call', alias: 'stub', tool: 'read_file', verdict: 'ALLOW', reasons: [] }));
    const audit = keep(await b.auditHistory({ kind: 'call' }));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ alias: 'stub', verdict: 'ALLOW' });

    const entries = keep(await b.connectEntries());
    expect(entries.stdio).toBeUndefined();
    expect(entries.http.json).toContain('Bearer <invitation>');
    expect(entries.http.json).toContain(`/mcp/${id}`);

    expect(changes.length).toBeGreaterThan(0);
    const all = JSON.stringify(outputs);
    expect(all).not.toContain(rootText);
    expect(all).not.toContain(SECRET_HEADER);
    expect(all).not.toContain(created.token);
    expect(JSON.stringify(await store.scope(id).registry.list())).not.toContain(created.token);
  });

  it('removes a server and its mappings, and rejects the placeholder alias', async () => {
    const b = backend();
    await b.addHttpServer({ alias: 'stub', url: 'https://stub.example.com/mcp' });
    await b.setResourceMapping('stub', 'read_file', 'path');
    await b.removeServer('stub');
    expect(await b.listServers()).toEqual([]);
    expect((await store.scope(id).config.load()).resources).toEqual({});
    expect(await code(b.addHttpServer({ alias: 'zzempty', url: 'https://stub.example.com/mcp' }))).toBe('conflict');
    expect(await code(b.refreshServer('zzempty'))).toBe('not_found');
  });

  it('rejects stdio, env: headers, and unsafe upstream addresses without storing anything', async () => {
    const b = backend();
    expect(await code(b.proposeStdioServer({ alias: 'x', command: 'node' }))).toBe('policy_denied');
    expect(await code(b.confirmStdioServer('p', 'node'))).toBe('policy_denied');
    expect(await code(b.addHttpServer({ alias: 'a', url: 'https://stub.example.com/mcp', headers: { authorization: 'env:HOME' } }))).toBe('invalid_input');
    expect(await code(b.addHttpServer({ alias: 'a', url: 'http://stub.example.com/mcp' }))).toBe('policy_denied');
    expect(await code(b.addHttpServer({ alias: 'a', url: 'https://169.254.169.254/mcp' }))).toBe('policy_denied');
    const internal = backend({ resolver: async () => ['10.0.0.5'] });
    let message = '';
    try {
      await internal.addHttpServer({ alias: 'a', url: 'https://stub.example.com/mcp' });
    } catch (e) {
      message = JSON.stringify([(e as ConsoleError).code, (e as Error).message]);
    }
    expect(message).toContain('policy_denied');
    expect(message).not.toContain('10.0.0.5');
    expect((await store.scope(id).config.load()).servers).toEqual([]);
  });

  it('enforces server, tool, and invitation quotas with too_many', async () => {
    const b = backend({ quotas: { servers: 1, tools: 1, invitations: 1 } });
    const added = await b.addHttpServer({ alias: 'stub', url: 'https://stub.example.com/mcp' });
    expect(await code(b.addHttpServer({ alias: 'other', url: 'https://other.example.com/mcp' }))).toBe('too_many');

    await b.approveIdentity('stub', added.identityId!);
    const tools = await b.listTools('stub');
    const [first, second] = [tools.find((t) => t.name === 'read_file')!, tools.find((t) => t.name === 'list_files')!];
    await b.approveTool('stub', 'read_file', first.fingerprint);
    expect(await code(b.approveTool('stub', 'list_files', second.fingerprint))).toBe('too_many');

    const spec = { label: 'a', tools: ['stub__read_file'], prefixes: ['/case/42/'], expires: '1h' };
    await b.createInvitation(spec);
    expect(await code(b.createInvitation(spec))).toBe('too_many');
  });

  it('refuses an invitation session other than the workspace session', async () => {
    const b = backend();
    const spec = { label: 'a', tools: ['stub__read_file'], prefixes: ['/case/42/'], expires: '1h' };
    expect(await code(b.createInvitation({ ...spec, session: 'other' }))).toBe('session_invalid');
    const { hosted } = await b.info();
    expect((await b.createInvitation({ ...spec, session: hosted!.session })).view.rules.session).toBe(hosted!.session);
  });

  it('adds the demo upstream and reports identity_changed after the changeling toggle', async () => {
    const b = backend();
    const view = await b.addDemoServer();
    expect(view).toMatchObject({ alias: 'demo', status: 'connected' });
    await b.approveIdentity('demo', view.identityId!);
    await b.setDemoChanged(true);
    expect((await b.info()).hosted!.demo).toEqual({ available: true, present: true, changed: true });
    expect((await b.listServers())[0]!.status).toBe('identity_changed');
    expect(seenHeaders).toEqual([]); // the demo never goes through the https connector
    expect(await code(backend({ demo: undefined }).addDemoServer())).toBe('policy_denied');
  });

  it("does not see another workspace's data", async () => {
    const other = await createHostedWorkspace({ store, keys, authority, cap: 10 });
    await backend().addHttpServer({ alias: 'stub', url: 'https://stub.example.com/mcp' });
    const b2 = backend({ workspaceId: other!.id });
    expect(await b2.listServers()).toEqual([]);
    expect(await b2.listInvitations()).toEqual([]);
  });
});
