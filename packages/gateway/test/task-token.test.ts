import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createAuthority } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import { runCli } from '../src/cli.js';

const NOW = new Date('2026-12-01T12:00:00Z');
const TASKS = [
  '- [ ] 1. Alpha',
  '  - [ ] 1.1 Do it',
  '    - Touch `packages/gateway/src/x.ts`',
  '- [ ] 2. Beta',
  '  - [ ] 2.1 No paths here',
  '- [ ] 3. Evil',
  '  - [ ] 3.1 Touch `.kiro/settings/mcp.json`',
  '',
].join('\n');

const execFileP = (cmd: string, args: string[]) =>
  new Promise<string>((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true }, (e, out) => (e ? reject(e) : resolve(out)));
  });

const dirs: string[] = [];
let authority: Authority;
beforeAll(async () => {
  authority = await createAuthority({ now: () => NOW });
});
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), 'uninvited-task-'));
  dirs.push(root);
  await mkdir(path.join(root, 'keys'));
  await writeFile(path.join(root, 'tasks.md'), TASKS);
  await writeFile(
    path.join(root, 'uninvited.config.json'),
    JSON.stringify({ version: 1, servers: [{ alias: 'x', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }] }),
  );
  const keyDir = path.join(root, 'keys');
  const run = async (args: string[]) => {
    let out = '';
    let err = '';
    const code = await runCli(args, { stdout: (s) => (out += s), stderr: (s) => (err += s) }, { cwd: root, keyDir, now: () => NOW, authority });
    return { code, out, err };
  };
  const state = async () => JSON.parse(await readFile(path.join(root, '.uninvited', 'task-state.json'), 'utf8')) as Record<string, unknown>;
  const token = () => readFile(path.join(root, '.uninvited', 'task-token'), 'utf8').then((t) => t.trim());
  return { root, run, state, token, tasks: path.join(root, 'tasks.md') };
}

describe('task-scope', () => {
  it('prints prefixes (exit 0), empty scope exits 1, unknown id exits 2, and writes nothing', async () => {
    const t = await setup();
    const ok = await t.run(['task-scope', t.tasks, '1.1']);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('allow /packages/gateway/src/');
    const json = await t.run(['task-scope', t.tasks, '1.1', '--json']);
    expect(JSON.parse(json.out).prefixes).toContain('/packages/gateway/src/');
    expect((await t.run(['task-scope', t.tasks, '2.1'])).code).toBe(1);
    const bad = await t.run(['task-scope', t.tasks, '9.9']);
    expect(bad).toMatchObject({ code: 2, out: '' });
    await expect(stat(path.join(t.root, '.uninvited'))).rejects.toThrow();
    await expect(stat(path.join(t.root, 'keys', 'root.key'))).rejects.toThrow();
  });
});

describe('task-start and task-end', () => {
  it('mints the scope it reports when the task names many directories', async () => {
    const t = await setup();
    const paths = Array.from({ length: 20 }, (_, i) => `modules/part-${i}/file.ts`);
    await writeFile(t.tasks, ['- [ ] 1.1 Update modules', ...paths.map(file => `  - Touch \`${file}\``)].join('\n'));
    const preview = JSON.parse((await t.run(['task-scope', t.tasks, '1.1', '--json'])).out);
    expect(preview.prefixes).toHaveLength(16);
    expect(preview.truncated).toBe(true);
    expect(preview.prefixes).toContain('/docs/kiro-journal/');
    const started = await t.run(['task-start', t.tasks, '1.1']);
    expect(started.code).toBe(0);
    expect((await t.state()).prefixes).toEqual(preview.prefixes);
  });
  it('keeps state and token for retry when revocation cannot load the public key', async () => {
    const t = await setup();
    expect((await t.run(['task-start', t.tasks, '1.1'])).code).toBe(0);
    const publicKey = path.join(t.root, 'keys', 'root.pub');
    const backup = `${publicKey}.saved`;
    await rename(publicKey, backup);
    try {
      const outcome = await t.run(['task-end']);
      expect(outcome.code).toBe(3);
      expect(outcome.out).not.toContain('revoked');
      expect(await t.state()).toMatchObject({ status: 'active' });
      expect(await t.token()).not.toBe('');
    } finally {
      await rename(backup, publicKey);
    }
    expect(await t.run(['task-end'])).toMatchObject({ code: 0, out: 'task ended, invitation revoked\n' });
  });
  it('mints a scoped token, writes state, never prints it, and task-end revokes it', async () => {
    const t = await setup();
    const s = await t.run(['task-start', t.tasks, '1.1']);
    expect(s.code).toBe(0);
    const token = await t.token();
    expect(token).toMatch(/^[A-Za-z0-9_=-]+$/);
    expect(s.out + s.err).not.toContain(token);
    const st = await t.state();
    expect(st).toMatchObject({ version: 1, status: 'active', taskId: '1.1' });
    expect(JSON.stringify(st)).not.toContain(token);
    const cfg = ['--config', path.join(t.root, 'uninvited.config.json'), '--key-dir', path.join(t.root, 'keys')];
    const inScope = ['check', token, 'kiro__write', '/packages/gateway/src/a.ts', ...cfg];
    expect((await t.run(inScope)).out).toMatch(/^ALLOW/);
    expect((await t.run(['check', token, 'kiro__write', '/hr/x.md', ...cfg])).out).toMatch(/^DENY/);
    if (process.platform !== 'win32') expect((await stat(path.join(t.root, '.uninvited', 'task-token'))).mode & 0o077).toBe(0);

    const e = await t.run(['task-end']);
    expect(e.code).toBe(0);
    expect(e.out + e.err).not.toContain(token);
    expect((await t.run(inScope)).out).toMatch(/^DENY revoked/);
    await expect(t.token()).rejects.toThrow();
    expect((await t.state())['status']).toBe('ended');
    const again = await t.run(['task-end']);
    expect(again).toMatchObject({ code: 0, out: 'no active task\n' });
  });

  it('empty scope writes state empty, no token, exit 1; workspace-wide mints prefix /', async () => {
    const t = await setup();
    expect((await t.run(['task-start', t.tasks, '2.1'])).code).toBe(1);
    expect((await t.state())['status']).toBe('empty');
    await expect(t.token()).rejects.toThrow();
    expect((await t.run(['task-start', t.tasks, '3.1'])).code).toBe(1);
    const w = await t.run(['task-start', t.tasks, '2.1', '--workspace-wide']);
    expect(w.code).toBe(0);
    expect((await t.state())['prefixes']).toEqual(['/']);
  });

  it('rejects out-of-bound expiry and call budget with exit 2 and mints nothing', async () => {
    const t = await setup();
    expect((await t.run(['task-start', t.tasks, '1.1', '--expires', '5h'])).code).toBe(2);
    expect((await t.run(['task-start', t.tasks, '1.1', '--max-calls', '1001'])).code).toBe(2);
    expect((await t.run(['task-start', t.tasks, '9.9'])).code).toBe(2);
    await expect(stat(path.join(t.root, '.uninvited'))).rejects.toThrow();
  });

  it('a second start revokes the leftover active token', async () => {
    const t = await setup();
    await t.run(['task-start', t.tasks, '1.1']);
    const first = await t.token();
    await t.run(['task-start', t.tasks, '1.1']);
    const cfg = ['--config', path.join(t.root, 'uninvited.config.json'), '--key-dir', path.join(t.root, 'keys')];
    expect((await t.run(['check', first, 'kiro__write', '/packages/gateway/src/a.ts', ...cfg])).out).toMatch(/^DENY revoked/);
    expect((await t.run(['check', await t.token(), 'kiro__write', '/packages/gateway/src/a.ts', ...cfg])).out).toMatch(/^ALLOW/);
  });
});

// Each start runs whoami and icacls on Windows; under a full parallel run 5 s is too short.
describe('task commands: additional examples (task 3.3)', { timeout: 60_000 }, () => {
  const cfgArgs = (root: string) => ['--config', path.join(root, 'uninvited.config.json'), '--key-dir', path.join(root, 'keys')];

  it('task-scope --json has the full shape, lists rejections, and a bad option exits 2', async () => {
    const t = await setup();
    const ok = JSON.parse((await t.run(['task-scope', t.tasks, '1.1', '--json'])).out);
    expect(Object.keys(ok).sort()).toEqual(['prefixes', 'rejected', 'source', 'taskId', 'truncated']);
    expect(ok).toMatchObject({ taskId: '1.1', source: 'task', truncated: false, rejected: [] });
    expect(ok.prefixes).toEqual(['/docs/kiro-journal/', '/packages/gateway/src/']);
    const evil = await t.run(['task-scope', t.tasks, '3.1', '--json']);
    expect(evil.code).toBe(1);
    expect(JSON.parse(evil.out)).toMatchObject({
      prefixes: [],
      rejected: [{ text: '.kiro/settings/mcp.json', reason: 'protected' }],
    });
    const none = await t.run(['task-scope', t.tasks, '2.1', '--json']);
    expect(JSON.parse(none.out)).toMatchObject({ source: 'none', prefixes: [] });
    expect((await t.run(['task-scope', t.tasks, '1.1', '--bogus'])).code).toBe(2);
    await expect(readFile(path.join(t.root, 'missing.md'))).rejects.toThrow();
    expect((await t.run(['task-scope', path.join(t.root, 'missing.md'), '1.1'])).code).toBe(2);
  });

  it('an unlocated start revokes the previous task invitation', async () => {
    const t = await setup();
    expect((await t.run(['task-start', t.tasks, '1.1'])).code).toBe(0);
    const token = await t.token();
    expect((await t.run(['task-start', '--unlocated'])).code).toBe(0);
    expect(await t.state()).toMatchObject({ status: 'unlocated' });
    expect((await t.run(['check', token, 'kiro__write', '/packages/gateway/src/a.ts', ...cfgArgs(t.root)])).out).toMatch(/^DENY revoked/);
  });

  it('--unlocated writes state unlocated only: no token, no key, exit 0; extra arguments exit 2', async () => {
    const t = await setup();
    const r = await t.run(['task-start', '--unlocated']);
    expect(r.code).toBe(0);
    expect(await t.state()).toMatchObject({ version: 1, status: 'unlocated' });
    await expect(t.token()).rejects.toThrow();
    expect(await readdir(path.join(t.root, 'keys'))).toEqual([]);
    expect((await t.run(['task-start', '--unlocated', t.tasks, '1.1'])).code).toBe(2);
    expect((await t.run(['task-start', '--unlocated', '--workspace-wide'])).code).toBe(2);
  });

  it('the token file is owner-only (POSIX mode)', async () => {
    if (process.platform === 'win32') return;
    const t = await setup();
    expect((await t.run(['task-start', t.tasks, '1.1'])).code).toBe(0);
    expect((await stat(path.join(t.root, '.uninvited', 'task-token'))).mode & 0o777).toBe(0o600);
  });

  it('the token file ACL is limited to the current user (Windows icacls)', async () => {
    if (process.platform !== 'win32') return;
    const t = await setup();
    expect((await t.run(['task-start', t.tasks, '1.1'])).code).toBe(0);
    const file = path.join(t.root, '.uninvited', 'task-token');
    const user = (await execFileP('whoami', [])).trim();
    const acl = await execFileP('icacls', [file]);
    expect(acl.toLowerCase()).toContain(user.toLowerCase());
    for (const other of ['Everyone', 'BUILTIN\\Users', 'Authenticated Users']) {
      expect(acl.toLowerCase()).not.toContain(other.toLowerCase());
    }
  });

  it('state writes leave no temp file, and a failed write keeps the previous state intact', async () => {
    const t = await setup();
    await t.run(['task-start', t.tasks, '1.1']);
    expect((await readdir(path.join(t.root, '.uninvited'))).sort()).toEqual(['task-state.json', 'task-token']);
    const before = await readFile(path.join(t.root, '.uninvited', 'task-state.json'), 'utf8');
    expect(before.endsWith('\n')).toBe(true);
    // Block the temp file name with a directory so the write fails before the rename.
    await mkdir(path.join(t.root, '.uninvited', `task-state.json.${process.pid}.tmp`));
    const r = await t.run(['task-start', t.tasks, '2.1']);
    expect(r.code).toBe(3);
    expect(await readFile(path.join(t.root, '.uninvited', 'task-state.json'), 'utf8')).toBe(before);
  });

  it('an empty-scope start revokes the leftover active token and removes the token file', async () => {
    const t = await setup();
    await t.run(['task-start', t.tasks, '1.1']);
    const first = await t.token();
    expect((await t.run(['task-start', t.tasks, '2.1'])).code).toBe(1);
    await expect(t.token()).rejects.toThrow();
    const denied = await t.run(['check', first, 'kiro__write', '/packages/gateway/src/a.ts', ...cfgArgs(t.root)]);
    expect(denied.out).toMatch(/^DENY revoked/);
  });

  it('bound errors exit 2 before any key is created or any state is written', async () => {
    const t = await setup();
    for (const args of [
      ['--expires', '241m'],
      ['--expires', '5h'],
      ['--expires', 'soon'],
      ['--max-calls', '1001'],
      ['--max-calls', '0'],
      ['--bogus'],
    ]) {
      const r = await t.run(['task-start', t.tasks, '1.1', ...args]);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.out).toBe('');
    }
    expect(await readdir(path.join(t.root, 'keys'))).toEqual([]);
    await expect(stat(path.join(t.root, '.uninvited'))).rejects.toThrow();
  });

  it('expiry defaults to 30m and accepts exactly 4h; max-calls defaults to 100 and accepts 1000', async () => {
    const t = await setup();
    await t.run(['task-start', t.tasks, '1.1']);
    expect((await t.state())['expiresAt']).toBe(new Date(NOW.getTime() + 30 * 60_000).toISOString());
    const token = await t.token();
    const spend = ['check', token, 'kiro__write', '/packages/gateway/src/a.ts', ...cfgArgs(t.root), '--spend'];
    for (let i = 0; i < 100; i++) expect((await t.run(spend)).out, `call ${i + 1}`).toMatch(/^ALLOW/);
    expect((await t.run(spend)).out).toMatch(/^DENY budget/);

    expect((await t.run(['task-start', t.tasks, '1.1', '--expires', '4h', '--max-calls', '1000'])).code).toBe(0);
    expect((await t.state())['expiresAt']).toBe(new Date(NOW.getTime() + 4 * 3_600_000).toISOString());
  });

  it('no token text appears in any stdout or stderr, including error and no-op runs', async () => {
    const t = await setup();
    const outputs: string[] = [];
    const collect = async (args: string[]) => {
      const r = await t.run(args);
      outputs.push(r.out, r.err);
      return r;
    };
    await collect(['task-start', t.tasks, '1.1']);
    const token = await t.token();
    await collect(['task-start', t.tasks, '1.1', '--expires', '9h']);
    await collect(['task-scope', t.tasks, '1.1', '--json']);
    await collect(['task-start', t.tasks, '3.1']);
    await collect(['task-start', t.tasks, '1.1', '--workspace-wide']);
    const wide = await t.token();
    await collect(['task-end']);
    await collect(['task-end']);
    for (const o of outputs) {
      expect(o).not.toContain(token);
      expect(o).not.toContain(wide);
    }
    const state = await readFile(path.join(t.root, '.uninvited', 'task-state.json'), 'utf8');
    expect(state).not.toContain(token);
    expect(state).not.toContain(wide);
  });
});
