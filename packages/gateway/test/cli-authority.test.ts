import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createAuthority } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import { runCli } from '../src/cli.js';

const NOW = new Date('2026-12-01T12:00:00Z');
const dirs: string[] = [];
let authority: Authority;

beforeAll(async () => {
  authority = await createAuthority({ now: () => NOW });
});
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const d = await mkdtemp(path.join(tmpdir(), 'uninvited-cli-auth-'));
  dirs.push(d);
  return d;
}

async function run(args: string[], keyDir: string) {
  let out = '';
  let err = '';
  const code = await runCli(
    args,
    { stdout: (s) => (out += s), stderr: (s) => (err += s) },
    { keyDir, now: () => NOW, authority },
  );
  return { code, out, err };
}

async function mint(keyDir: string, extra: string[] = []): Promise<string> {
  const r = await run(['invite', '--tools', 'crypt__read_file', '--prefix', '/case/42/', '--expires', '1h', ...extra], keyDir);
  expect(r.code).toBe(0);
  return r.out.trim();
}

describe('CLI invite, narrow, check', () => {
  it('invite prints exactly the token and a newline; narrow then check gives ALLOW and DENY', async () => {
    const dir = await tempDir();
    const r = await run(['invite', '--tools', 'crypt__read_file,crypt__list_files', '--prefix', '/case/42/', '--expires', '1h'], dir);
    expect(r.code).toBe(0);
    expect(r.err).toBe('');
    expect(r.out).toMatch(/^[A-Za-z0-9_=-]+\n$/);
    const token = r.out.trim();

    const n = await run(['narrow', token, '--tools', 'crypt__read_file', '--delegated-to', 'agent-b'], dir);
    expect(n.code).toBe(0);
    expect(n.out).toMatch(/^[A-Za-z0-9_=-]+\n$/);
    const narrowed = n.out.trim();

    const allow = await run(['check', narrowed, 'crypt__read_file', '/case/42/notes.md'], dir);
    expect(allow).toEqual({ code: 0, out: 'ALLOW blocks=1\n', err: '' });
    const wrongTool = await run(['check', narrowed, 'crypt__list_files', '/case/42/'], dir);
    expect(wrongTool.code).toBe(1);
    expect(wrongTool.out).toMatch(/^DENY logic blocks=1\n$/);
    const wrongPath = await run(['check', narrowed, 'crypt__read_file', '/hr/salaries.csv'], dir);
    expect(wrongPath.code).toBe(1);
    expect(wrongPath.out).toMatch(/^DENY logic /);
    const parentOk = await run(['check', token, 'crypt__list_files', '/case/42/'], dir);
    expect(parentOk.code).toBe(0);
  });

  it('denies a traversal path', async () => {
    const dir = await tempDir();
    const token = await mint(dir);
    const r = await run(['check', token, 'crypt__read_file', '/case/42/../../hr/x'], dir);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^DENY resource_invalid /);
  });

  it('binds --session and --fingerprint', async () => {
    const dir = await tempDir();
    const fp = `sha256:${'a'.repeat(64)}`;
    const token = await mint(dir, ['--session', 'session-AAAA1111', '--fingerprint', `crypt__read_file=${fp}`]);
    const base = ['check', token, 'crypt__read_file', '/case/42/a.md'];
    expect((await run([...base, '--session', 'session-AAAA1111', '--fingerprint', fp], dir)).code).toBe(0);
    expect((await run([...base, '--fingerprint', fp], dir)).code).toBe(1);
    expect((await run([...base, '--session', 'session-BBBB2222', '--fingerprint', fp], dir)).code).toBe(1);
    expect((await run([...base, '--session', 'session-AAAA1111', '--fingerprint', `sha256:${'b'.repeat(64)}`], dir)).code).toBe(1);
  });

  it('bad flags and bad tokens exit 2 with empty stdout', async () => {
    const dir = await tempDir();
    const token = await mint(dir);
    const cases: string[][] = [
      ['invite', '--tools', 'crypt__read_file', '--prefix', '/case/42/'],
      ['invite', '--tools', 'crypt__read_file', '--prefix', '/case/42/', '--expires', '1w'],
      ['invite', '--tools', 'crypt__read_file', '--prefix', '/case/42', '--expires', '1h'],
      ['invite', '--tools', 'crypt__read_file', '--prefix', '/case/42/', '--expires', '1h', '--bogus', 'x'],
      ['narrow', token],
      ['narrow', 'not-a-token', '--tools', 'crypt__read_file'],
      ['check', 'not-a-token', 'crypt__read_file', '/case/42/a'],
      ['check', token, 'noseparator', '/case/42/a'],
      ['check', token],
    ];
    for (const args of cases) {
      const r = await run(args, dir);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.out).toBe('');
      expect(r.err).not.toContain(token);
    }
  });

  it('narrow and check exit 3 when root.pub is missing', async () => {
    const dir = await tempDir();
    const token = await mint(dir);
    const empty = await tempDir();
    const n = await run(['narrow', token, '--tools', 'crypt__read_file'], empty);
    expect(n.code).toBe(3);
    expect(n.out).toBe('');
    const c = await run(['check', token, 'crypt__read_file', '/case/42/a'], empty);
    expect(c.code).toBe(3);
    expect(c.out).toBe('');
  });

  it('never prints private key text', async () => {
    const dir = await tempDir();
    const token = await mint(dir);
    const priv = (await readFile(path.join(dir, 'root.key'), 'utf8')).trim();
    expect(priv.length).toBeGreaterThan(8);
    const outputs = [
      await run(['narrow', token, '--tools', 'crypt__read_file'], dir),
      await run(['check', token, 'crypt__read_file', '/case/42/a'], dir),
      await run(['check', 'garbage', 'crypt__read_file', '/case/42/a'], dir),
    ];
    for (const r of outputs) {
      expect(r.out + r.err).not.toContain(priv);
    }
    expect(token).not.toContain(priv);
  });
});
