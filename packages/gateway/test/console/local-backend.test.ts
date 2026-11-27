import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createCryptFilesServer } from '@uninvited/demo-servers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setupAuthority } from '../../src/authority-check.js';
import { createLocalBackend } from '../../src/console/index.js';
import type { ConsoleBackend } from '../../src/console/index.js';
import { loadConfig } from '../../src/config.js';
import { createGateway } from '../../src/proxy.js';
import type { Gateway } from '../../src/proxy.js';
import type { UpstreamConnector } from '../../src/upstream.js';

let dir: string;
let keyDir: string;
let configPath: string;
let gateway: Gateway | undefined;
let agent: Client | undefined;
let connects: string[];

// The only upstream: an in-process crypt-files server for the alias `crypt`. Any other alias fails.
const connector: UpstreamConnector = async (server) => {
  connects.push(server.alias);
  if (server.alias !== 'crypt') throw new Error('no such upstream');
  const handle = await createCryptFilesServer();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await handle.server.connect(b);
  return a;
};

beforeEach(async () => {
  connects = [];
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-local-backend-'));
  keyDir = path.join(dir, 'keys');
  configPath = path.join(dir, 'uninvited.config.json');
  await writeFile(
    configPath,
    JSON.stringify({
      version: 1,
      servers: [{ alias: 'seed', transport: 'http', url: 'http://127.0.0.1:9/mcp' }],
    }),
    'utf8',
  );
});

afterEach(async () => {
  await agent?.close().catch(() => undefined);
  await gateway?.close().catch(() => undefined);
  agent = undefined;
  gateway = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function untilRows(backend: ConsoleBackend, want: (rows: Awaited<ReturnType<ConsoleBackend['auditHistory']>>) => boolean) {
  const end = Date.now() + 4000;
  for (;;) {
    const rows = await backend.auditHistory({ kind: 'call' });
    if (want(rows) || Date.now() > end) return rows;
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('createLocalBackend', () => {
  it('runs the whole flow: add, approve identity and tool, invite, call, audit, revoke, denied', async () => {
    const backend = await createLocalBackend({ configPath, keyDir, connector });

    const info = await backend.info();
    expect(info).toMatchObject({ kind: 'local', label: 'uninvited.config.json' });
    expect(info.authority).toMatch(/^ed25519\//);

    // 1. Add the server. The console only edits the config; nothing is approved yet.
    const added = await backend.addHttpServer({ alias: 'crypt', url: 'http://127.0.0.1:9100/mcp' });
    expect(added).toMatchObject({ alias: 'crypt', transport: 'http' });
    expect(added.identityId).toMatch(/^sha256:/);
    expect((await backend.listServers()).map((s) => s.alias)).toEqual(['seed', 'crypt']);

    // Which argument names a path is set through the backend. Until then the tool is unmapped.
    expect(await backend.listResourceMappings('crypt')).toEqual([]);
    await backend.setResourceMapping('crypt', 'read_file', 'path');
    await backend.setResourceMapping('crypt', 'list_files', 'prefix');
    expect(await backend.listResourceMappings('crypt')).toEqual([
      { alias: 'crypt', tool: 'list_files', arg: 'prefix' },
      { alias: 'crypt', tool: 'read_file', arg: 'path' },
    ]);

    // 2. Approve the identity the user saw, then the tool by the fingerprint the user saw.
    await backend.approveIdentity('crypt', added.identityId!);
    const before = await backend.listTools('crypt');
    const readFileTool = before.find((t) => t.name === 'read_file')!;
    expect(readFileTool.state).toBe('new');
    expect(readFileTool.stringArgs).toContain('path');
    const approved = await backend.approveTool('crypt', 'read_file', readFileTool.fingerprint);
    expect(approved.state).toBe('approved');

    // 3. Create an invitation. Token text appears only in this response.
    const created = await backend.createInvitation({
      label: 'case reader',
      tools: ['crypt__read_file'],
      prefixes: ['/case/42/'],
      expires: '1h',
    });
    expect(created.view.status).toBe('active');
    const registry = await readFile(path.join(dir, '.uninvited', 'console', 'invitations.json'), 'utf8');
    expect(registry).not.toContain(created.token);

    // 4. A real gateway on the same config, lockfile, stores, and key.
    const config = await loadConfig(configPath);
    const authority = await setupAuthority(config, { env: { UNINVITED_TOKEN: created.token }, keyDir });
    expect(authority).toBeDefined();
    gateway = createGateway({ config, connector, authority: authority!.check });
    await gateway.start();
    const [a, b] = InMemoryTransport.createLinkedPair();
    await gateway.connect(b);
    agent = new Client({ name: 'agent', version: '0' });
    await agent.connect(a);

    const call = { name: 'crypt__read_file', arguments: { path: '/case/42/notes.md' } };
    const ok = await agent.callTool(call);
    expect(ok.isError).not.toBe(true);

    // 5. The allowed call is in the console's audit history, and nothing in it carries token text.
    const rows = await untilRows(backend, (r) => r.some((x) => x.verdict === 'ALLOW'));
    expect(rows.find((r) => r.verdict === 'ALLOW')).toMatchObject({ alias: 'crypt', tool: 'read_file' });
    expect(JSON.stringify(rows)).not.toContain(created.token);

    // 6. Revoke, and the same call is denied.
    const revoked = await backend.revokeInvitation(created.view.id);
    expect(revoked.status).toBe('revoked');
    const denied = await agent.callTool(call);
    expect(denied.isError).toBe(true);
    const after = await untilRows(backend, (r) => r.some((x) => x.verdict === 'DENY'));
    expect(after.some((r) => r.verdict === 'DENY')).toBe(true);

    // The console never started the stdio-style upstreams it only lists, and the seed was only probed.
    expect(connects.every((alias) => alias === 'seed' || alias === 'crypt')).toBe(true);
  });

  it('gives connect entries with placeholders only, and an empty history and usage on a fresh config', async () => {
    const backend = await createLocalBackend({ configPath, keyDir, connector, httpUrl: 'http://127.0.0.1:8787/mcp' });
    const entries = await backend.connectEntries();
    expect(entries.http.json).toContain('<invitation>');
    expect(entries.http.json).toContain('http://127.0.0.1:8787/mcp');
    expect(entries.stdio!.json).toContain(path.basename(configPath));
    expect(await backend.auditHistory({})).toEqual([]);
    expect(await backend.usage()).toEqual([]);
    expect(await backend.live.status()).toEqual({ status: 'idle' });
  });
});
