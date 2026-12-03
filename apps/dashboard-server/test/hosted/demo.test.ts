import dns from 'node:dns';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createAuthority } from '@uninvited/authority';
import { CHANGED_DESCRIPTION } from '@uninvited/demo-servers';
import { parseConfig } from '../../../../packages/gateway/src/config.js';
import { createHostedBackend, createHostedWorkspace, DEMO_SERVER_URL } from '../../../../packages/gateway/src/hosted/backend.js';
import { deriveSubkeys } from '../../../../packages/gateway/src/hosted/crypto.js';
import { createMemoryWorkspaceStore } from '../../../../packages/gateway/src/hosted/memory-store.js';
import { createGateway } from '../../../../packages/gateway/src/proxy.js';
import type { UpstreamConnector } from '../../../../packages/gateway/src/upstream.js';
import { createDemoUpstream } from '../../src/hosted/demo.js';

async function listDescriptions(transport: Awaited<ReturnType<ReturnType<typeof createDemoUpstream>['connect']>>) {
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    return Object.fromEntries(tools.map((t) => [t.name, t.description]));
  } finally {
    await client.close();
  }
}

afterEach(() => vi.restoreAllMocks());

describe('in-process demo upstream', () => {
  it('the changeling flag changes the listed description on the next connection', async () => {
    const demo = createDemoUpstream();
    const before = await listDescriptions(await demo.connect(false));
    const after = await listDescriptions(await demo.connect(true));
    expect(before['read_file']).toBe('Read a file by absolute path.');
    expect(after['read_file']).toBe(CHANGED_DESCRIPTION);
    expect(after['list_files']).toBe(before['list_files']);
  });

  it('serves only fixed fixtures', async () => {
    const client = new Client({ name: 'test', version: '0.0.0' });
    await client.connect(await createDemoUpstream().connect(false));
    const bad = await client.callTool({ name: 'read_file', arguments: { path: 'C:\\Windows\\win.ini' } });
    expect(bad.isError).toBe(true);
    await client.close();
  });

  it('through createHostedBackend: approve, call, flip the changeling flag, see "Not who you invited"; no DNS or socket', async () => {
    const netSpy = vi.spyOn(net, 'connect');
    const tlsSpy = vi.spyOn(tls, 'connect');
    const lookupSpy = vi.spyOn(dns, 'lookup');
    const resolver = vi.fn(async () => {
      throw new Error('the demo URL must never be resolved');
    });
    const dir = await mkdtemp(path.join(tmpdir(), 'uninvited-hosted-demo-'));
    try {
      const keys = deriveSubkeys(randomBytes(32).toString('base64'));
      const store = createMemoryWorkspaceStore();
      const authority = await createAuthority({});
      const created = await createHostedWorkspace({ store, keys, authority, cap: 5 });
      const id = created!.id;
      const demo = createDemoUpstream();
      const backend = createHostedBackend({
        store,
        workspaceId: id,
        keys,
        authority,
        publicBaseUrl: 'https://uninvited.example.com',
        ephemeral: true,
        resolver,
        demo,
      });

      const view = await backend.addDemoServer();
      expect(view).toMatchObject({ alias: 'demo', status: 'connected' });
      await backend.approveIdentity('demo', view.identityId!);
      for (const t of await backend.listTools('demo')) await backend.approveTool('demo', t.name, t.fingerprint);

      // A real gateway over the workspace's stored lock. It routes the one demo URL like the backend does.
      const rec = () => store.find(id);
      const connector: UpstreamConnector = async (server) => {
        if (server.transport !== 'http' || server.url !== DEMO_SERVER_URL) throw new Error('only the demo is reachable in this test');
        return demo.connect((await rec())?.demoChanged === true);
      };
      const lockText = await store.scope(id).lock.read();
      await writeFile(path.join(dir, 'uninvited.lock'), lockText!, 'utf8');
      const config = parseConfig(
        JSON.stringify({ version: 1, authority: 'off', lockfile: 'uninvited.lock', auditLog: 'audit.jsonl', servers: [{ alias: 'demo', transport: 'http', url: DEMO_SERVER_URL }] }),
        dir,
      );
      async function open() {
        const gateway = createGateway({ config, connector, hosted: true });
        await gateway.start();
        const [a, b] = InMemoryTransport.createLinkedPair();
        await gateway.connect(b);
        const agent = new Client({ name: 'agent', version: '0' });
        await agent.connect(a);
        return { agent, close: async () => { await agent.close(); await gateway.close(); } };
      }

      const first = await open();
      const ok = await first.agent.callTool({ name: 'demo__read_file', arguments: { path: '/case/42/notes.md' } });
      expect(ok.isError).not.toBe(true);
      await first.close();

      await backend.setDemoChanged(true);
      const second = await open();
      const res = await second.agent.callTool({ name: 'demo__read_file', arguments: { path: '/case/42/notes.md' } });
      expect(res.isError).toBe(true);
      const denyText = JSON.stringify(res.content);
      expect(denyText).toContain('Not who you invited');
      expect(denyText).toContain('Tools view');
      expect(denyText).not.toContain('uninvited diff');
      expect((await second.agent.listTools()).tools.map((t) => t.name)).not.toContain('demo__read_file');
      await second.close();

      expect(new URL(DEMO_SERVER_URL).hostname.endsWith('.invalid')).toBe(true);
      expect(resolver).not.toHaveBeenCalled();
      expect(lookupSpy).not.toHaveBeenCalled();
      expect(netSpy).not.toHaveBeenCalled();
      expect(tlsSpy).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
