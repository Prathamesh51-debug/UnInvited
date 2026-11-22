import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const scriptsDir = fileURLToPath(new URL('../../../scripts/', import.meta.url));
const cliPath = join(scriptsDir, 'scan-secrets.mjs');
const libPath = join(scriptsDir, 'secret-scan-lib.mjs');

// Built at run time so this file holds no marker that the scanner would flag in the real repository.
const fakeKey = 'ed25519-private/' + 'ab12cd34'.repeat(4);

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
  GIT_CONFIG_GLOBAL: '',
  GIT_CONFIG_NOSYSTEM: '1',
};

const dirs: string[] = [];

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd,
    env: gitEnv,
    stdio: 'ignore',
    windowsHide: true,
  });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed`);
}

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'uninvited-scan-'));
  dirs.push(dir);
  git(dir, 'init', '-q');
  return dir;
}

function commitFile(dir: string, name: string, content: string): void {
  writeFileSync(join(dir, name), content);
  git(dir, 'add', name);
  git(dir, 'commit', '-q', '-m', `edit ${name}`);
}

function scan(...args: string[]) {
  const r = spawnSync(process.execPath, [cliPath, ...args], {
    env: gitEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('scan-secrets CLI', () => {
  it('exits 1 for a secret that was added and then removed, without printing it', () => {
    const repo = makeRepo();
    commitFile(repo, 'notes.txt', `key = ${fakeKey}\n`);
    commitFile(repo, 'notes.txt', 'clean\n');
    const r = scan('--repo', repo);
    expect(r.code).toBe(1);
    expect(r.out).toContain('private-key-prefix');
    expect(r.out).toContain('notes.txt:1');
    expect(r.out).not.toContain(fakeKey);
  });

  it('exits 0 for a clean repository', () => {
    const repo = makeRepo();
    commitFile(repo, 'readme.txt', 'hello\n');
    expect(scan('--repo', repo).code).toBe(0);
  });

  it('exits 0 when the only finding is an allowlisted fixture string', () => {
    const repo = makeRepo();
    commitFile(repo, 'fixture.txt', `sample ${fakeKey}\n`);
    expect(scan('--repo', repo).code).toBe(1);

    const allowDir = mkdtempSync(join(tmpdir(), 'uninvited-allow-'));
    dirs.push(allowDir);
    const allowFile = join(allowDir, 'allow.json');
    writeFileSync(
      allowFile,
      JSON.stringify({ paths: [], strings: [fakeKey], reasons: { [fakeKey]: 'test fixture' } }),
    );
    expect(scan('--repo', repo, '--allow', allowFile).code).toBe(0);
  });

  it('flags a committed .env file even when its content is harmless', () => {
    const repo = makeRepo();
    mkdirSync(join(repo, 'cfg'));
    commitFile(repo, join('cfg', '.env'), 'A=1\n');
    const r = scan('--repo', repo);
    expect(r.code).toBe(1);
    expect(r.out).toContain('env-file');
  });

  it('exits 2 for an unknown flag and for a flag without a value', () => {
    expect(scan('--bogus').code).toBe(2);
    expect(scan('--repo').code).toBe(2);
  });
});

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

describe.skipIf(!existsSync(join(repoRoot, '.git')))('real repository', () => {
  it('has no findings across its history', () => {
    const r = scan('--repo', repoRoot);
    expect(r.out).not.toMatch(/finding\(s\)/);
    expect(r.code).toBe(0);
  }, 60_000);
});

describe('scanner sources', () => {
  const sources = [cliPath, libPath].map((p) => [p, readFileSync(p, 'utf8')] as const);

  it('imports only node: built-ins and relative files', () => {
    for (const [, text] of sources) {
      const specs = [...text.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
      for (const spec of specs) expect(spec.startsWith('node:') || spec.startsWith('./')).toBe(true);
      expect(text).not.toMatch(/\brequire\s*\(/);
    }
  });

  it('never starts a process through a shell', () => {
    for (const [, text] of sources) {
      expect(text).not.toMatch(/shell\s*:\s*true/);
      expect(text).not.toMatch(/\bexec(Sync|File|FileSync)?\s*\(\s*['"`]/);
    }
  });
});
