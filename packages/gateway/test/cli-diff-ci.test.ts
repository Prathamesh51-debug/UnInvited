import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { Server } from '@modelcontextprotocol/server';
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

interface FakeTool {
  name: string;
  description: string;
  inputSchema: { type: 'object' };
}
const tool = (name: string, description: string): FakeTool => ({ name, description, inputSchema: { type: 'object' } });

describe('diff --ci markdown and GITHUB_STEP_SUMMARY', () => {
  let live: FakeTool[];
  let down: boolean;

  const fake: UpstreamConnector = async () => {
    if (down) throw new Error('refused Bearer SECRET-VALUE');
    const server = new Server({ name: 'fake', version: '0' }, { capabilities: { tools: {} } });
    server.setRequestHandler('tools/list', async () => ({ tools: live }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    return a;
  };

  async function go(args: string[], env: NodeJS.ProcessEnv = {}) {
    let out = '';
    let err = '';
    const deps: CliDeps = { connector: fake, cwd: dir, env };
    const code = await runCli(args, { stdout: (s) => (out += s), stderr: (s) => (err += s) }, deps);
    return { code, out, err };
  }

  const cells = (line: string) => line.split(/(?<!\\)\|/);

  beforeEach(() => {
    down = false;
    live = [tool('keep', 'k'), tool('gone', 'g'), tool('edit', 'old')];
  });

  it('renders added, changed (field rows) and removed tables', async () => {
    await go(['approve', 'crypt']);
    live = [tool('keep', 'k'), tool('edit', 'new'), tool('fresh', 'f')];
    const r = await go(['diff', '--ci']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('## UnInvited change watch: changes found');
    expect(r.out).toContain('### `crypt`');
    expect(r.out).toContain('**Added (unapproved)**');
    expect(r.out).toContain('| Tool | Fingerprint |');
    expect(r.out).toMatch(/\| `fresh` \| `[^`]+` \|/);
    expect(r.out).toContain('| `edit` | `description` | `"old"` | `"new"` |');
    expect(r.out).toContain('**Removed**');
    expect(r.out).toContain('| `gone` |');
    expect(r.out).not.toContain('`keep`');
  });

  it('renders an unapproved server identity', async () => {
    const r = await go(['diff', '--ci']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('Server identity is **');
    expect(r.out).toContain('Not who you invited');
  });

  it('renders an unreachable server with a reason code only', async () => {
    await go(['approve', 'crypt']);
    down = true;
    const r = await go(['diff', '--ci']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('`upstream_unavailable`');
    expect(r.out).toContain('Treated as changed');
    expect(r.out).not.toContain('SECRET-VALUE');
    expect(r.out).not.toContain('refused');
  });

  it('escapes | and newlines in tool names and descriptions so tables keep their shape', async () => {
    await go(['approve', 'crypt']);
    live = [
      tool('keep', 'k'),
      tool('gone', 'g'),
      tool('edit', 'a|b\nc\r\n| x | y |\n---'),
      tool('ev|il\n| x |\n', 'd'),
    ];
    const r = await go(['diff', '--ci']);
    const lines = r.out.split('\n');
    const rows = lines.filter((l) => l.startsWith('| ') && !l.startsWith('| Tool'));
    for (const row of rows) {
      const expected = row.includes('`description`') ? 6 : row.includes('`ev') ? 4 : undefined;
      if (expected !== undefined) expect(cells(row)).toHaveLength(expected);
    }
    expect(r.out).toContain('`ev\\|il \\| x \\| `');
    for (const l of lines) {
      if (l === '' || l.startsWith('|') || l.startsWith('**') || l.startsWith('#')) continue;
      expect(l).toMatch(/^(No differences|Could not|Server identity)/);
    }
  });

  it('appends to an existing summary file without overwriting it', async () => {
    await go(['approve', 'crypt']);
    const summary = path.join(dir, 'summary.md');
    await writeFile(summary, 'before\n');
    const a = await go(['diff', '--ci'], { GITHUB_STEP_SUMMARY: summary });
    const b = await go(['diff', '--ci'], { GITHUB_STEP_SUMMARY: summary });
    expect(await readFile(summary, 'utf8')).toBe(`before\n${a.out}${b.out}`);
  });

  it('keeps the exit code and prints a fixed warning when the summary path is unwritable', async () => {
    await go(['approve', 'crypt']);
    live = [tool('keep', 'k')];
    const bad = path.join(dir, 'no-such-dir', 'x', 'summary.md');
    const r = await go(['diff', '--ci'], { GITHUB_STEP_SUMMARY: bad });
    expect(r.code).toBe(1);
    expect(r.err).toBe('cannot write GITHUB_STEP_SUMMARY\n');
    expect(r.err).not.toContain(bad);
    const clean = await go(['diff', '--ci'], { GITHUB_STEP_SUMMARY: dir });
    expect(clean.err).toBe('cannot write GITHUB_STEP_SUMMARY\n');
    expect(clean.code).toBe(1);
  });

  it('writes no upstream error text to the summary file', async () => {
    await go(['approve', 'crypt']);
    down = true;
    const summary = path.join(dir, 'summary.md');
    const r = await go(['diff', '--ci'], { GITHUB_STEP_SUMMARY: summary });
    const text = await readFile(summary, 'utf8');
    expect(text).not.toContain('SECRET-VALUE');
    expect(r.err).not.toContain('SECRET-VALUE');
  });
});
