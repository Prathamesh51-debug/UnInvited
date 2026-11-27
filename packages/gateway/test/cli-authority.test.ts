import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createAuthority, loadRootPublicKey } from '@uninvited/authority';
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

  it('--arg builds a oneOf set and check --arg decides ALLOW or DENY', async () => {
    const dir = await tempDir();
    const token = await mint(dir, ['--arg', 'to=a@x.org', '--arg', 'to=b@x.org']);
    const base = ['check', token, 'crypt__read_file', '/case/42/a.md'];
    expect((await run([...base, '--arg', 'to=a@x.org'], dir)).code).toBe(0);
    expect((await run([...base, '--arg', 'to=b@x.org'], dir)).code).toBe(0);
    expect((await run([...base, '--arg', 'to=c@x.org'], dir)).code).toBe(1);
    expect((await run(base, dir)).code).toBe(1);
  });

  it('--arg-suffix matches after lowercasing, on narrow too', async () => {
    const dir = await tempDir();
    const token = await mint(dir);
    const n = await run(['narrow', token, '--arg-suffix', 'to=@example.com'], dir);
    expect(n.code).toBe(0);
    const base = ['check', n.out.trim(), 'crypt__read_file', '/case/42/a.md'];
    expect((await run([...base, '--arg', 'to=Bob@Example.COM'], dir)).code).toBe(0);
    expect((await run([...base, '--arg', 'to=bob@evil.org'], dir)).code).toBe(1);
  });

  it('--window is checked against the injected clock (12:00 UTC)', async () => {
    const dir = await tempDir();
    const inside = await mint(dir, ['--window', '11:00-13:00']);
    const outside = await mint(dir, ['--window', '13:00-14:00']);
    const wrapIn = await mint(dir, ['--window', '23:00-12:30']);
    const args = ['crypt__read_file', '/case/42/a.md'];
    expect((await run(['check', inside, ...args], dir)).code).toBe(0);
    expect((await run(['check', outside, ...args], dir)).code).toBe(1);
    expect((await run(['check', wrapIn, ...args], dir)).code).toBe(0);
  });

  it('--max-calls and --once mint tokens the check preview still allows', async () => {
    const dir = await tempDir();
    for (const extra of [['--max-calls', '3'], ['--once']]) {
      const token = await mint(dir, extra);
      expect((await run(['check', token, 'crypt__read_file', '/case/42/a.md'], dir)).code).toBe(0);
    }
    const token = await mint(dir);
    const n = await run(['narrow', token, '--once'], dir);
    expect(n.code).toBe(0);
  });

  it('rejects malformed rule flags with exit 2, empty stdout, and no token echo', async () => {
    const dir = await tempDir();
    const token = await mint(dir);
    const fresh = await tempDir();
    const invite = ['invite', '--tools', 'crypt__read_file', '--prefix', '/case/42/', '--expires', '1h'];
    const cases: string[][] = [
      [...invite, '--max-calls', '3', '--once'],
      [...invite, '--once', '--max-calls', '3'],
      [...invite, '--max-calls', '0'],
      [...invite, '--max-calls', '1.5'],
      [...invite, '--max-calls', '-2'],
      [...invite, '--max-calls', 'abc'],
      [...invite, '--window', '25:00-26:00'],
      [...invite, '--window', '09:60-10:00'],
      [...invite, '--window', '9:00-10:00'],
      [...invite, '--window', '10:00-10:00'],
      [...invite, '--window', '09:00-10:00', '--window', '10:00-11:00'],
      [...invite, '--arg', 'novalue'],
      [...invite, '--arg', '=x'],
      [...invite, '--arg', 'to='],
      [...invite, '--arg', 'bad-name=x'],
      [...invite, '--arg-suffix', 'to=@a', '--arg-suffix', 'to=@b'],
      [...invite, '--once', '--once'],
      ['narrow', token, '--max-calls', '2', '--once'],
      ['check', token, 'crypt__read_file', '/case/42/a', '--arg', 'to'],
      ['check', token, 'crypt__read_file', '/case/42/a', '--arg', 'to=a', '--arg', 'to=b'],
      ['check', token, 'crypt__read_file', '/case/42/a', '--once'],
      ['check', token, 'crypt__read_file', '/case/42/a', '--window', '09:00-10:00'],
    ];
    for (const args of cases) {
      const r = await run(args, fresh);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.out).toBe('');
      expect(r.err).not.toContain(token);
    }
    // Bad input never creates a root key.
    await expect(readFile(path.join(fresh, 'root.key'), 'utf8')).rejects.toThrow();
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

describe('CLI revoke', () => {
  const HEX = /^[0-9a-f]{128}$/;
  async function withConfig(): Promise<{ dir: string; config: string; cwd: string }> {
    const cwd = await tempDir();
    const config = path.join(cwd, 'uninvited.config.json');
    await writeFile(
      config,
      JSON.stringify({
        version: 1,
        servers: [{ alias: 'crypt', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
        revocationDir: 'rev',
      }),
    );
    return { dir: await tempDir(), config, cwd };
  }
  const revokeRun = async (args: string[], keyDir: string, cwd: string) => {
    let out = '';
    let err = '';
    const code = await runCli(
      args,
      { stdout: (s) => (out += s), stderr: (s) => (err += s) },
      { keyDir, now: () => NOW, authority, cwd },
    );
    return { code, out, err };
  };

  it('revokes a token by its last block id, prints only the id, and check then denies it', async () => {
    const { dir, config, cwd } = await withConfig();
    const parent = await mint(dir);
    const child = (await run(['narrow', parent, '--expires', '30m'], dir)).out.trim();
    const sibling = (await run(['narrow', parent, '--expires', '20m'], dir)).out.trim();
    const grandchild = (await run(['narrow', child, '--expires', '10m'], dir)).out.trim();
    const r = await revokeRun(['revoke', child, '--config', config], dir, cwd);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^revoked [0-9a-f]{128}\n$/);
    expect(r.out).not.toContain(child);
    const base = ['crypt__read_file', '/case/42/a.md', '--config', config];
    const denied = await revokeRun(['check', child, ...base], dir, cwd);
    expect(denied.code).toBe(1);
    expect(denied.out).toMatch(/^DENY revoked /);
    expect((await revokeRun(['check', grandchild, ...base], dir, cwd)).code).toBe(1);
    expect((await revokeRun(['check', parent, ...base], dir, cwd)).code).toBe(0);
    expect((await revokeRun(['check', sibling, ...base], dir, cwd)).code).toBe(0);
    // Without --config nothing is consulted.
    expect((await run(['check', child, 'crypt__read_file', '/case/42/a.md'], dir)).code).toBe(0);
  });

  it('revokes a bare 128-hex id with the same effect', async () => {
    const { dir, config, cwd } = await withConfig();
    const token = await mint(dir);
    const rr = await revokeRun(['revoke', token, '--config', config], dir, cwd);
    expect(rr.err).toBe('');
    const id = rr.out.trim().split(' ')[1]!;
    expect(id).toMatch(HEX);
    const other = await mint(dir, ['--once']);
    const otherId = authority.parse(other, await loadRootPublicKey(authority.biscuit, dir)).revocationId;
    const r = await revokeRun(['revoke', otherId, '--config', config], dir, cwd);
    expect(r).toEqual({ code: 0, out: `revoked ${otherId}\n`, err: '' });
    expect((await revokeRun(['check', other, 'crypt__read_file', '/case/42/a.md', '--config', config], dir, cwd)).code).toBe(1);
    expect(await readFile(path.join(cwd, 'rev', 'revoked.txt'), 'utf8')).toBe(`${id}\n${otherId}\n`);
  });

  it('bad input exits 2 with empty stdout and never echoes the argument', async () => {
    const { dir, config, cwd } = await withConfig();
    const token = await mint(dir);
    const cases: string[][] = [
      ['revoke'],
      ['revoke', 'not-a-token', '--config', config],
      ['revoke', 'a'.repeat(64), '--config', config],
      ['revoke', 'A'.repeat(128), '--config', config],
      ['revoke', 'a'.repeat(129), '--config', config],
      ['revoke', token, token, '--config', config],
      ['revoke', token, '--bogus', 'x', '--config', config],
      ['revoke', token, '--config', config, '--config', config],
      ['revoke', token, '--config', path.join(cwd, 'missing.json')],
    ];
    for (const args of cases) {
      const r = await revokeRun(args, dir, cwd);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.out).toBe('');
      expect(r.err).not.toContain(token);
    }
    await expect(readFile(path.join(cwd, 'rev', 'revoked.txt'), 'utf8')).rejects.toThrow();
  });

  it('a token from another root key is rejected (exit 2) and writes nothing', async () => {
    const { dir, config, cwd } = await withConfig();
    await mint(dir);
    const foreign = await mint(await tempDir());
    const r = await revokeRun(['revoke', foreign, '--config', config], dir, cwd);
    expect(r.code).toBe(2);
    await expect(readFile(path.join(cwd, 'rev', 'revoked.txt'), 'utf8')).rejects.toThrow();
  });
});

describe('CLI check --spend', () => {
  async function setup() {
    const cwd = await tempDir();
    const config = path.join(cwd, 'uninvited.config.json');
    await writeFile(
      config,
      JSON.stringify({
        version: 1,
        servers: [{ alias: 'crypt', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv' }],
        revocationDir: 'rev',
        usageDir: 'use',
      }),
    );
    const dir = await tempDir();
    const go = async (args: string[]) => {
      let out = '';
      let err = '';
      const code = await runCli(
        args,
        { stdout: (s) => (out += s), stderr: (s) => (err += s) },
        { keyDir: dir, now: () => NOW, authority, cwd },
      );
      return { code, out, err };
    };
    const spendArgs = ['crypt__read_file', '/case/42/a.md', '--config', config, '--spend'];
    return { dir, config, go, spendArgs };
  }

  it('a max-calls token allows N spends, then denies with DENY budget', async () => {
    const { dir, go, spendArgs, config } = await setup();
    const token = await mint(dir, ['--max-calls', '2']);
    expect((await go(['check', token, ...spendArgs])).out).toBe('ALLOW blocks=1\n');
    expect((await go(['check', token, ...spendArgs])).code).toBe(0);
    const third = await go(['check', token, ...spendArgs]);
    expect(third).toEqual({ code: 1, out: 'DENY budget blocks=1\n', err: '' });
    expect(third.out).not.toContain(token);
    // Without --spend nothing is consumed or enforced.
    expect((await go(['check', token, 'crypt__read_file', '/case/42/a.md', '--config', config])).code).toBe(0);
  });

  it('a narrowed child cannot exceed the parent budget, and a denied call burns nothing', async () => {
    const { dir, go, spendArgs } = await setup();
    const parent = await mint(dir, ['--max-calls', '2']);
    const child = (await go(['narrow', parent, '--max-calls', '10'])).out.trim();
    expect((await go(['check', child, ...spendArgs])).code).toBe(0);
    expect((await go(['check', child, ...spendArgs])).code).toBe(0);
    expect((await go(['check', child, ...spendArgs])).out).toBe('DENY budget blocks=2\n');
    // The parent's counter is shared and stays at 2 (the denied call released its counts).
    expect((await go(['check', parent, ...spendArgs])).out).toBe('DENY budget blocks=1\n');
  });

  it('does not spend on DENY, and a revoked token is denied without spending', async () => {
    const { dir, go, spendArgs, config } = await setup();
    const token = await mint(dir, ['--max-calls', '1']);
    const bad = await go(['check', token, 'crypt__read_file', '/hr/x', '--config', config, '--spend']);
    expect(bad.out).toMatch(/^DENY logic /);
    expect((await go(['revoke', token, '--config', config])).code).toBe(0);
    expect((await go(['check', token, ...spendArgs])).out).toMatch(/^DENY revoked /);
    const fresh = await mint(dir, ['--max-calls', '1']);
    expect((await go(['check', fresh, ...spendArgs])).code).toBe(0);
  });

  it('--spend without --config exits 2', async () => {
    const { dir, go } = await setup();
    const token = await mint(dir, ['--max-calls', '1']);
    const r = await go(['check', token, 'crypt__read_file', '/case/42/a.md', '--spend']);
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(r.err).not.toContain(token);
  });
});
