import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// No static import of anything that loads Biscuit: the spy must be in place first.
const spy = vi.spyOn(process.stdout, 'write');
const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});

describe('authority wiring stdout', () => {
  it('writes nothing to stdout while loading Biscuit, starting, and serving a call', async () => {
    vi.resetModules();
    const { Client, InMemoryTransport } = await import('@modelcontextprotocol/client');
    const { createCryptFilesServer } = await import('@uninvited/demo-servers');
    const { createAuthority, loadOrCreateRootKey } = await import('@uninvited/authority');
    const { parseConfig } = await import('../src/config.js');
    const { setupAuthority } = await import('../src/authority-check.js');
    const { createGateway } = await import('../src/proxy.js');

    const dir = await mkdtemp(path.join(tmpdir(), 'uninvited-astdout-'));
    dirs.push(dir);
    const keyDir = path.join(dir, 'keys');
    await mkdir(path.join(dir, 'srv'));
    await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
    const config = parseConfig(
      JSON.stringify({
        version: 1,
        lockfile: 'uninvited.lock',
        auditLog: 'audit.jsonl',
        resources: { crypt: { read_file: { arg: 'path' } } },
        servers: [{ alias: 'crypt', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
      }),
      dir,
    );

    // Root key through the same safe loader the gateway uses.
    const authority = await createAuthority();
    await loadOrCreateRootKey(authority.biscuit, keyDir);

    const setup = await setupAuthority(config, { env: {}, keyDir });
    expect(setup).toBeDefined();

    const handles: Awaited<ReturnType<typeof createCryptFilesServer>>[] = [];
    const connector = async () => {
      const handle = await createCryptFilesServer();
      handles.push(handle);
      const [a, b] = InMemoryTransport.createLinkedPair();
      await handle.server.connect(b);
      return a;
    };
    const gateway = createGateway({ config, connector, authority: setup!.check });
    await gateway.start();
    const [a, b] = InMemoryTransport.createLinkedPair();
    await gateway.connect(b);
    const agent = new Client({ name: 'agent', version: '0' });
    await agent.connect(a);
    const res = await agent.callTool({ name: 'crypt__read_file', arguments: { path: '/case/42/notes.md' } });
    expect(res.isError).toBe(true); // nothing approved, no token: denied, still no stdout
    await agent.close();
    await gateway.close();

    expect(spy.mock.calls.length).toBe(0);
  });
});
