import net from 'node:net';
import tls from 'node:tls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { CHANGED_DESCRIPTION } from '@uninvited/demo-servers';
import { createHostedConnector } from '../../../../packages/gateway/src/hosted/connector.js';
import { DEMO_UPSTREAM_URL } from '../../../../packages/gateway/src/hosted/demo.js';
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
  it('opens no socket and lists the original description', async () => {
    const netSpy = vi.spyOn(net, 'connect');
    const tlsSpy = vi.spyOn(tls, 'connect');
    const connector = createHostedConnector({ demo: createDemoUpstream(), demoChanged: () => false });
    const transport = await connector({ transport: 'http', url: DEMO_UPSTREAM_URL } as never, '.');
    const d = await listDescriptions(transport);
    expect(d['read_file']).toBe('Read a file by absolute path.');
    expect(netSpy).not.toHaveBeenCalled();
    expect(tlsSpy).not.toHaveBeenCalled();
  });

  it('the changeling flag changes the listed description on the next connection', async () => {
    let changed = false;
    const connector = createHostedConnector({ demo: createDemoUpstream(), demoChanged: () => changed });
    const server = { transport: 'http', url: DEMO_UPSTREAM_URL } as never;
    const before = await listDescriptions(await connector(server, '.'));
    changed = true;
    const after = await listDescriptions(await connector(server, '.'));
    expect(after['read_file']).toBe(CHANGED_DESCRIPTION);
    expect(after['read_file']).not.toBe(before['read_file']);
    expect(after['list_files']).toBe(before['list_files']);
  });

  it('serves only fixed fixtures', async () => {
    const client = new Client({ name: 'test', version: '0.0.0' });
    await client.connect(await createDemoUpstream().connect(false));
    const bad = await client.callTool({ name: 'read_file', arguments: { path: 'C:\\Windows\\win.ini' } });
    expect(bad.isError).toBe(true);
    await client.close();
  });

  it('other URLs still go through the policy and are denied', async () => {
    const connector = createHostedConnector({ demo: createDemoUpstream() });
    await expect(connector({ transport: 'http', url: 'uninvited-demo://other' } as never, '.')).rejects.toThrow();
  });
});
