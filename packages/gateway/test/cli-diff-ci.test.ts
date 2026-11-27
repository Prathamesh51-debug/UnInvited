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
let lockPath: string;
let changed: boolean;
let failing: boolean;

const connector: UpstreamConnector = async () => {
  if (failing) throw new Error('boom Bearer SECRET-VALUE');
  const handle = await createCryptFilesServer();
  if (changed) handle.triggerDescriptionChange();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await handle.server.connect(b);
  return a;
};

async function run(args: string[], env: NodeJS.ProcessEnv = {}) {
  let out = '';
  let err = '';
  const deps: CliDeps = { connector, cwd: dir, env };
  const code = await runCli(args, { stdout: (s) => (out += s), stderr: (s) => (err += s) }, deps);
  return { code, out, err };
}

beforeEach(async () => {
  changed = false;
  failing = false;
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-cli-ci-'));
  await mkdir(path.join(dir, 'srv'));
  await writeFile(path.join(dir, 'srv', 'behavior.mjs'), 'export {};\n');
  lockPath = path.join(dir, 'uninvited.lock');
  await writeFile(
    path.join(dir, 'uninvited.config.json'),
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

describe('diff --ci', () => {
  it('exits 1 with an unapproved server, then 0 once approved, without writing the lock', async () => {
    const first = await run(['diff', '--ci']);
    expect(first.code).toBe(1);
    expect(first.out).toContain('changes found');
    await expect(readFile(lockPath, 'utf8')).rejects.toThrow();
    // lock is required: approve first
    expect((await run(['approve', 'crypt'])).code).toBe(0);
    const before = await readFile(lockPath, 'utf8');
    const ok = await run(['diff', '--ci']);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('No differences');
    expect(await readFile(lockPath, 'utf8')).toBe(before);
  });

  it('renders field-level diffs for a changed tool and exits 1', async () => {
    await run(['approve', 'crypt']);
    changed = true;
    const r = await run(['diff', '--ci']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('**Changed**');
    expect(r.out).toContain('| Tool | Field | Before | After |');
    expect(r.out).toContain('description');
  });

  it('appends to GITHUB_STEP_SUMMARY when set, and not otherwise', async () => {
    await run(['approve', 'crypt']);
    const summary = path.join(dir, 'summary.md');
    await writeFile(summary, 'existing\n');
    const r = await run(['diff', '--ci'], { GITHUB_STEP_SUMMARY: summary });
    const text = await readFile(summary, 'utf8');
    expect(text.startsWith('existing\n')).toBe(true);
    expect(text).toContain(r.out);
    const other = path.join(dir, 'none.md');
    await run(['diff', '--ci'], { GITHUB_STEP_SUMMARY: '' });
    await expect(readFile(other, 'utf8')).rejects.toThrow();
  });

  it('an unreachable server exits 1 and never prints upstream error text', async () => {
    await run(['approve', 'crypt']);
    failing = true;
    const r = await run(['diff', '--ci']);
    expect(r.code).toBe(1);
    expect(r.out).not.toContain('SECRET-VALUE');
    expect(r.err).not.toContain('SECRET-VALUE');
  });

  it('rejects bad flag combinations with exit 2', async () => {
    expect((await run(['diff', '--ci', 'crypt'])).code).toBe(2);
    expect((await run(['status', '--ci'])).code).toBe(2);
    expect((await run(['diff', '--ci', '--ci'])).code).toBe(2);
    expect((await run(['diff', '--ci', '--bogus'])).code).toBe(2);
  });
});
