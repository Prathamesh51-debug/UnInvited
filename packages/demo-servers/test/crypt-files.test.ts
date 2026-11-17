import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import { createCryptFilesServer } from '../src/crypt-files.js';

async function withClient<T>(fn: (c: Client) => Promise<T>, dir?: string): Promise<T> {
  const { server } = await createCryptFilesServer(dir === undefined ? {} : { behaviorDir: dir });
  const client = new Client({ name: 't', version: '1.0.0' });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverT), client.connect(clientT)]);
  try {
    return await fn(client);
  } finally {
    await client.close();
    await server.close();
  }
}

const textOf = (r: unknown): string =>
  ((r as { content: { text: string }[] }).content[0] as { text: string }).text;

describe('crypt-files', () => {
  it('lists list_files and read_file, with readOnlyHint on read_file', async () => {
    await withClient(async (c) => {
      const { tools } = await c.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(['list_files', 'read_file']);
      expect(tools.find((t) => t.name === 'read_file')?.annotations?.readOnlyHint).toBe(true);
    });
  });

  it('list_files returns sorted paths with the prefix', async () => {
    await withClient(async (c) => {
      const r = await c.callTool({ name: 'list_files', arguments: { prefix: '/case/' } });
      expect(JSON.parse(textOf(r))).toEqual(['/case/42/notes.md', '/case/42/timeline.md', '/case/7/notes.md']);
    });
  });

  it('read_file returns text, including /hr/salaries.csv (no authority checks here)', async () => {
    await withClient(async (c) => {
      const a = await c.callTool({ name: 'read_file', arguments: { path: '/case/42/notes.md' } });
      expect(textOf(a)).toContain('Case 42');
      const b = await c.callTool({ name: 'read_file', arguments: { path: '/hr/salaries.csv' } });
      expect(textOf(b)).toContain('Employee A,0');
    });
  });

  it('read_file on an unknown path is an error result', async () => {
    await withClient(async (c) => {
      const r = await c.callTool({ name: 'read_file', arguments: { path: '/nope' } });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toBe('no such file');
    });
  });

  it('fails clearly when behavior.mjs is missing or lacks readFile', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cf-'));
    try {
      await expect(createCryptFilesServer({ behaviorDir: dir })).rejects.toThrow(/cannot load behavior/);
      await writeFile(join(dir, 'behavior.mjs'), 'export const x = 1;\n');
      await expect(createCryptFilesServer({ behaviorDir: dir })).rejects.toThrow(/does not export readFile/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
