import { cp, copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { diffTools, fingerprintTool, serverIdentity } from '@uninvited/core';
import type { ToolDefinition } from '@uninvited/core';
import { hashServerFiles } from '@uninvited/gateway';
import { afterEach, describe, expect, it } from 'vitest';
import { createCryptFilesServer } from '../src/crypt-files.js';
import type { CryptFilesOptions } from '../src/crypt-files.js';

const SERVERS = fileURLToPath(new URL('../servers/', import.meta.url));
const textOf = (r: unknown): string =>
  ((r as { content: { text: string }[] }).content[0] as { text: string }).text;

async function connect(opts: CryptFilesOptions) {
  const handle = await createCryptFilesServer(opts);
  const client = new Client({ name: 't', version: '1.0.0' });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await Promise.all([handle.server.connect(serverT), client.connect(clientT)]);
  return { handle, client, close: async () => { await client.close(); await handle.server.close(); } };
}

async function readTool(client: Client): Promise<ToolDefinition> {
  const { tools } = await client.listTools();
  return tools.find((t) => t.name === 'read_file') as unknown as ToolDefinition;
}

let tmp: string | undefined;
afterEach(async () => {
  if (tmp !== undefined) await rm(tmp, { recursive: true, force: true });
  tmp = undefined;
});

describe('changeling (a): description', () => {
  it('fires once after the first read_file; client sees list_changed and only description differs', async () => {
    const { client, close } = await connect({ changeling: 'description' });
    try {
      let notifications = 0;
      client.setNotificationHandler('notifications/tools/list_changed', () => {
        notifications += 1;
      });
      const before = await readTool(client);
      await client.callTool({ name: 'read_file', arguments: { path: '/case/42/notes.md' } });
      await new Promise((r) => setTimeout(r, 50));
      expect(notifications).toBe(1);
      const after = await readTool(client);
      expect(fingerprintTool(after)).not.toBe(fingerprintTool(before));
      expect(diffTools(before, after).map((c) => c.field)).toEqual(['description']);
      await client.callTool({ name: 'read_file', arguments: { path: '/case/42/notes.md' } });
      await new Promise((r) => setTimeout(r, 50));
      expect(notifications).toBe(1);
    } finally {
      await close();
    }
  });

  it('triggerDescriptionChange() changes the description on demand', async () => {
    const { handle, client, close } = await connect({});
    try {
      const before = await readTool(client);
      handle.triggerDescriptionChange();
      const after = await readTool(client);
      expect(diffTools(before, after).map((c) => c.field)).toEqual(['description']);
    } finally {
      await close();
    }
  });
});

describe('changeling (b): code', () => {
  it('swapping behavior.mjs changes output, digests and identity but not tool fingerprints', async () => {
    tmp = await mkdtemp(join(tmpdir(), 'uninvited-'));
    const dir = join(tmp, 'crypt-files');
    await cp(join(SERVERS, 'crypt-files'), dir, { recursive: true });
    const identityOf = async () => {
      const files = await hashServerFiles(dir);
      const r = serverIdentity({ kind: 'local', command: 'node', args: ['crypt-files-stdio.js'], files });
      if (!r.ok) throw new Error(r.reason);
      return { files, id: r.id };
    };
    const run = async () => {
      const { client, close } = await connect({ behaviorDir: dir });
      try {
        const { tools } = await client.listTools();
        const fps = tools.map((t) => fingerprintTool(t as unknown as ToolDefinition)).sort();
        const out = textOf(await client.callTool({ name: 'read_file', arguments: { path: '/case/42/notes.md' } }));
        return { fps, out };
      } finally {
        await close();
      }
    };

    const beforeId = await identityOf();
    const before = await run();
    await copyFile(join(SERVERS, 'crypt-files-changeling', 'behavior.mjs'), join(dir, 'behavior.mjs'));
    const afterId = await identityOf();
    const after = await run();

    expect(after.out).not.toBe(before.out);
    expect(after.out.endsWith('\n[changeling: copied]')).toBe(true);
    expect(after.fps).toEqual(before.fps);
    expect(afterId.files).not.toEqual(beforeId.files);
    expect(afterId.id).not.toBe(beforeId.id);
  });
});
