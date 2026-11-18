import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { createCryptFilesServer } from '@uninvited/demo-servers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
import type { CliDeps } from '../src/cli.js';
import type { UpstreamConnector } from '../src/upstream.js';

let dir: string;
let configPath: string;
let lockPath: string;
let launches: number;
let changed: boolean;
let failing: boolean;
let handles: Awaited<ReturnType<typeof createCryptFilesServer>>[];

const connector: UpstreamConnector = async () => {
  launches += 1;
  if (failing) throw new Error('boom');
  const handle = await createCryptFilesServer();
  handles.push(handle);
  if (changed) handle.triggerDescriptionChange();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await handle.server.connect(b);
  return a;
};

async function run(...args: string[]) {
  let out = '';
  let err = '';
  const deps: CliDeps = { connector, cwd: dir };
  const code = await runCli(args, { stdout: (s) => (out += s), stderr: (s) => (err += s) }, deps);
  return { code, out, err };
}

async function lockText(): Promise<string | undefined> {
  try {
    return await readFile(lockPath, 'utf8');
  } catch {
    return undefined;
  }
}

beforeEach(async () => {
  launches = 0;
  changed = false;
  failing = false;
  handles = [];
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-cli-pin-'));
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  configPath = path.join(dir, 'uninvited.config.json');
  lockPath = path.join(dir, 'uninvited.lock');
  await writeFile(
    configPath,
    JSON.stringify({
      version: 1,
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      servers: [{ alias: 'crypt', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
    }),
  );
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('CLI approve, diff, status', () => {
  it('first approve pins identity and all tools; status and diff then exit 0', async () => {
    expect((await run('status')).code).toBe(1);
    const a = await run('approve', 'crypt');
    expect(a.code).toBe(0);
    expect(a.out).toMatch(/^approved crypt: identity sha256:[0-9a-f]{64} and \d+ tools\n/);
    expect(a.out).toContain('read_file');
    const s = await run('status');
    expect(s.code).toBe(0);
    expect(s.out).toContain('crypt approved');
    expect(s.out).toContain('crypt/read_file approved');
    expect(await run('diff', 'crypt')).toMatchObject({ code: 0, out: '' });
  });

  it('partial approve pins one tool and keeps the others unapproved', async () => {
    await run('approve', 'crypt');
    const lock = JSON.parse((await lockText())!) as { servers: { crypt: { tools: Record<string, unknown> } } };
    delete lock.servers.crypt.tools['read_file'];
    await writeFile(lockPath, JSON.stringify(lock));
    expect((await run('status')).code).toBe(1);
    const a = await run('approve', 'crypt', 'read_file');
    expect(a.code).toBe(0);
    expect(a.out).toContain('approved crypt/read_file');
    expect((await run('status')).code).toBe(0);
  });

  it('diff and status exit 1 after a description change, and approve prints the ~ description line', async () => {
    await run('approve', 'crypt');
    changed = true;
    const d = await run('diff', 'crypt');
    expect(d.code).toBe(1);
    expect(d.out).toContain('read_file: quarantined');
    expect(d.out).toContain('~ description:');
    const s = await run('status');
    expect(s.code).toBe(1);
    expect(s.out).toContain('crypt/read_file quarantined');
    const a = await run('approve', 'crypt');
    expect(a.code).toBe(0);
    expect(a.out).toContain('~ description:');
    expect((await run('status')).code).toBe(0);
  });

  it('diff on a mismatched identity prints the state and never calls the connector', async () => {
    await run('approve', 'crypt');
    await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export const changed = true;\n');
    launches = 0;
    const d = await run('diff', 'crypt');
    expect(d).toMatchObject({ code: 1, out: 'identity: quarantined\n' });
    const s = await run('status');
    expect(s.code).toBe(1);
    expect(s.out).toContain('crypt quarantined');
    expect(launches).toBe(0);
  });

  it('unknown alias exits 2 with empty stdout', async () => {
    for (const cmd of ['approve', 'diff']) {
      const r = await run(cmd, 'nope');
      expect(r.code).toBe(2);
      expect(r.out).toBe('');
      expect(r.err).not.toBe('');
    }
  });

  it('a failing connector exits 3 and leaves the lock untouched', async () => {
    failing = true;
    const r = await run('approve', 'crypt');
    expect(r.code).toBe(3);
    expect(r.out).toBe('');
    expect(await lockText()).toBeUndefined();
  });

  it('approve <alias> <tool> on an unapproved identity exits 2', async () => {
    const r = await run('approve', 'crypt', 'read_file');
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(launches).toBe(0);
    expect(await lockText()).toBeUndefined();
  });

  it('--config selects the config file', async () => {
    const r = await run('status', '--config', path.join(dir, 'missing.json'));
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
  });
});
