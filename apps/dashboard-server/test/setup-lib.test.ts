import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG,
  EXIT,
  TOKEN_FILE,
  checkNodeVersion,
  parseArgs,
  setup,
} from '../../../scripts/setup-lib.mjs';

const TOKEN = 'SECRETTOKENTEXTabc123_-=';
const CONFIG = JSON.stringify({
  servers: [{ alias: 'crypt-files' }],
  resources: { 'crypt-files': { read_file: {} } },
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'setup-lib-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface Harness {
  commands: string[];
  out: string[];
  err: string[];
  run: (extra?: Record<string, unknown>) => Promise<number>;
}

/** Fake runner: records commands, makes `init` write the config, `invite` print the token. */
function harness(opts: { failOn?: string; config?: string } = {}): Harness {
  const commands: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const runner = async (command: string) => {
    commands.push(command);
    if (opts.failOn !== undefined && command.includes(opts.failOn)) return { code: 1, stdout: '' };
    if (command.includes(' init ')) writeFileSync(path.join(dir, DEFAULT_CONFIG), opts.config ?? CONFIG);
    if (command.includes(' invite ')) return { code: 0, stdout: `${TOKEN}\n` };
    return { code: 0, stdout: '' };
  };
  return {
    commands,
    out,
    err,
    run: (extra = {}) =>
      setup({
        runner,
        cwd: dir,
        io: { stdout: (s: string) => out.push(s), stderr: (s: string) => err.push(s) },
        nodeVersion: 'v24.11.1',
        ...extra,
      }),
  };
}

describe('setup parseArgs', () => {
  it('defaults and accepts both flags', () => {
    expect(parseArgs([])).toEqual({ ok: true, options: { configPath: DEFAULT_CONFIG } });
    expect(parseArgs(['--config', 'a/b.json', '--key-dir', 'keys'])).toEqual({
      ok: true,
      options: { configPath: 'a/b.json', keyDir: 'keys' },
    });
  });

  it.each([
    [['--nope']],
    [['--config']],
    [['--config', '--key-dir']],
    [['--config', 'a b']],
    [['--config', 'a;rm']],
    [['--config', 'a&b']],
    [['--config', '$(x)']],
    [['--config', 'a`b`']],
    [['--config', 'a|b']],
    [['--config', 'a"b']],
    [['--config', '-x']],
    [['--config', 'a', '--config', 'b']],
    [['stray']],
  ])('rejects %j', (argv) => {
    expect(parseArgs(argv).ok).toBe(false);
  });

  it('property: parseArgs is total and every accepted path is shell-safe', () => {
    fc.assert(
      fc.property(fc.array(fc.oneof(fc.string(), fc.constantFrom('--config', '--key-dir', '')), { maxLength: 6 }), (argv) => {
        const r = parseArgs(argv);
        if (r.ok) {
          for (const v of [r.options.configPath, r.options.keyDir]) {
            if (v !== undefined) expect(v).toMatch(/^[A-Za-z0-9_.:\\/-]+$/);
          }
        } else {
          expect(r.message.length).toBeGreaterThan(0);
        }
      }),
    );
  });
});

describe('setup node check and bad input', () => {
  it('checkNodeVersion compares the major', () => {
    expect(checkNodeVersion('v24.0.0', 24).ok).toBe(true);
    expect(checkNodeVersion('v22.9.0', 24).ok).toBe(false);
    expect(checkNodeVersion('garbage', 24).ok).toBe(false);
  });

  it('old Node exits 2 and runs nothing', async () => {
    const h = harness();
    expect(await h.run({ nodeVersion: 'v22.1.0' })).toBe(EXIT.badInput);
    expect(h.commands).toEqual([]);
  });

  it('enforces the minimum Node patch version declared by the project', async () => {
    const h = harness();
    expect(await h.run({ nodeVersion: 'v24.11.0' })).toBe(EXIT.badInput);
    expect(h.commands).toEqual([]);
    expect(h.err.join('')).toContain('24.11.1');
  });

  it('an unsafe config path exits 2 and runs nothing', async () => {
    const h = harness();
    expect(await h.run({ configPath: 'x; rm -rf /' })).toBe(EXIT.badInput);
    expect(h.commands).toEqual([]);
  });
});

describe('setup run sequence', () => {
  it('first run initializes, approves, invites; second run skips init only', async () => {
    const h1 = harness();
    expect(await h1.run()).toBe(EXIT.ok);
    expect(h1.commands.map((c) => c.replace(/^node packages\/gateway\/bin\/uninvited\.mjs /, 'cli '))).toEqual([
      'pnpm install --frozen-lockfile',
      'pnpm -r build',
      `cli init --config ${DEFAULT_CONFIG}`,
      `cli approve crypt-files --config ${DEFAULT_CONFIG}`,
      'cli invite --tools crypt-files__read_file --prefix /case/42/ --expires 1h',
    ]);

    const h2 = harness();
    expect(await h2.run()).toBe(EXIT.ok);
    expect(h2.commands.some((c) => c.includes(' init '))).toBe(false);
    expect(h2.commands.filter((c) => c.includes(' approve '))).toHaveLength(1);
    expect(h2.commands.filter((c) => c.includes(' invite '))).toHaveLength(1);
    expect(readFileSync(path.join(dir, TOKEN_FILE), 'utf8').trim()).toBe(TOKEN);
  });

  it('passes --key-dir to invite', async () => {
    const h = harness();
    expect(await h.run({ keyDir: 'keys' })).toBe(EXIT.ok);
    expect(h.commands.at(-1)).toContain(' --key-dir keys');
    expect(JSON.parse(h.out.at(-1)!).mcpServers.uninvited.args.slice(-2)).toEqual([
      '--key-dir',
      path.join(dir, 'keys').replace(/\\/g, '/'),
    ]);
  });

  it('uses the same optional session when minting and connecting in Kiro', async () => {
    const parsed = parseArgs(['--session', 'demo-keeper']);
    expect(parsed.ok).toBe(true);
    expect(parseArgs(['--session', 'short']).ok).toBe(false);
    const h = harness();
    expect(await h.run({ session: 'demo-keeper' })).toBe(EXIT.ok);
    expect(h.commands.at(-1)).toContain(' --session demo-keeper');
    const entry = JSON.parse(h.out.at(-1)!).mcpServers.uninvited;
    expect(entry.env.UNINVITED_SESSION).toBe('demo-keeper');
    expect(entry.env.UNINVITED_TOKEN).not.toBe(TOKEN);
  });

  it.each(['install', 'build', 'approve'])('a failing %s step exits 1 and stops', async (name) => {
    const failOn = name === 'install' ? 'pnpm install' : name === 'build' ? 'pnpm -r build' : ' approve ';
    const h = harness({ failOn });
    expect(await h.run()).toBe(EXIT.commandFailed);
    const failedAt = h.commands.findIndex((c) => c.includes(failOn));
    expect(h.commands).toHaveLength(failedAt + 1);
    expect(existsSync(path.join(dir, TOKEN_FILE))).toBe(false);
  });

  it('a failing invite exits 1 and writes no token file', async () => {
    const h = harness({ failOn: ' invite ' });
    expect(await h.run()).toBe(EXIT.commandFailed);
    expect(existsSync(path.join(dir, TOKEN_FILE))).toBe(false);
  });
});

describe('setup config and file-system errors', () => {
  it.each([
    ['invalid JSON', '{nope'],
    ['no servers', JSON.stringify({ servers: [] })],
    ['no mapped tools', JSON.stringify({ servers: [{ alias: 'a' }], resources: {} })],
    ['unsafe alias', JSON.stringify({ servers: [{ alias: 'a b' }], resources: { 'a b': { t: {} } } })],
  ])('config with %s exits 3 before approving', async (_name, config) => {
    writeFileSync(path.join(dir, DEFAULT_CONFIG), config);
    const h = harness();
    expect(await h.run()).toBe(EXIT.fileSystem);
    expect(h.commands.some((c) => c.includes(' approve ') || c.includes(' invite '))).toBe(false);
  });

  it('a token directory that cannot be created exits 3', async () => {
    writeFileSync(path.join(dir, '.uninvited'), 'a file, not a directory');
    const h = harness();
    expect(await h.run()).toBe(EXIT.fileSystem);
    expect(h.err.join('')).toContain('cannot write the invitation file');
  });

  it('a failing owner-only restriction on win32 exits 3 and removes the token file', async () => {
    const h = harness();
    let calls = 0;
    const restrict = async (_target: string, isDir: boolean) => {
      calls++;
      if (!isDir) throw new Error('icacls failed');
    };
    expect(await h.run({ platform: 'win32', restrict })).toBe(EXIT.fileSystem);
    expect(calls).toBe(2);
    expect(existsSync(path.join(dir, TOKEN_FILE))).toBe(false);
  });

  it('keeps the last working invitation if securing its replacement fails', async () => {
    expect(await harness().run()).toBe(EXIT.ok);
    const h = harness();
    const restrict = async (_target: string, isDir: boolean) => {
      if (!isDir) throw new Error('icacls failed');
    };
    expect(await h.run({ platform: 'win32', restrict })).toBe(EXIT.fileSystem);
    expect(readFileSync(path.join(dir, TOKEN_FILE), 'utf8').trim()).toBe(TOKEN);
  });
});

describe('setup secrecy', () => {
  it('never prints the token and never writes .kiro/settings', async () => {
    const h = harness();
    expect(await h.run()).toBe(EXIT.ok);
    expect(h.out.join('')).not.toContain(TOKEN);
    expect(h.err.join('')).not.toContain(TOKEN);
    expect(h.out.join('')).toContain(TOKEN_FILE.replace(/\\/g, '/'));
    expect(existsSync(path.join(dir, '.kiro'))).toBe(false);
  });

  it('does not print the token when a later step fails either', async () => {
    const h = harness({ failOn: ' approve ' });
    await h.run();
    expect(h.out.join('') + h.err.join('')).not.toContain(TOKEN);
  });

  it.skipIf(process.platform === 'win32')('token file is 0600 and its directory 0700 on POSIX', async () => {
    const h = harness();
    expect(await h.run()).toBe(EXIT.ok);
    expect(statSync(path.join(dir, TOKEN_FILE)).mode & 0o777).toBe(0o600);
    expect(statSync(path.join(dir, '.uninvited')).mode & 0o777).toBe(0o700);
  });

  it.skipIf(process.platform !== 'win32')('token file ACL excludes broad groups on Windows', async () => {
    const h = harness();
    expect(await h.run()).toBe(EXIT.ok);
    const acl = execFileSync('icacls', [path.join(dir, TOKEN_FILE)], { encoding: 'utf8' });
    expect(acl).not.toMatch(/Everyone|BUILTIN\\Users|Authenticated Users/i);
  });
});

describe('setup pin notes', () => {
  const NPX_CONFIG = JSON.stringify({
    servers: [
      { alias: 'crypt-files', transport: 'stdio', command: 'npx', args: ['-y', 'some-pkg'], env: { API_KEY: 'super-secret-env-value' } },
    ],
    resources: { 'crypt-files': { read_file: {} } },
  });
  const pinDefaults = {
    npxPinWarning: (s: { alias: string; command?: string }) =>
      s.command === 'npx' ? { alias: s.alias, pkg: 'some-pkg', suggestion: 'some-pkg@<exact version>' } : undefined,
    suggestIdentityDir: async () => ({ ok: false, reason: 'not_node' }),
  };

  it('prints the warning on stderr, keeps the exit code, and never edits an existing config (10.6, 11.6, 11.7)', async () => {
    writeFileSync(path.join(dir, DEFAULT_CONFIG), NPX_CONFIG);
    const h = harness();
    expect(await h.run({ pinDefaults })).toBe(EXIT.ok);
    expect(h.err.join('')).toContain('some-pkg');
    expect(h.out.join('')).not.toContain('some-pkg@<exact version>');
    expect((h.err.join('') + h.out.join(''))).not.toContain('super-secret-env-value');
    expect(h.commands.some((c) => c.includes(' init '))).toBe(false);
    expect(readFileSync(path.join(dir, DEFAULT_CONFIG), 'utf8')).toBe(NPX_CONFIG);
  });

  it('a throwing helper does not change the exit code', async () => {
    const h = harness();
    const bad = {
      npxPinWarning: () => {
        throw new Error('boom');
      },
      suggestIdentityDir: async () => ({ ok: false, reason: 'unreadable' }),
    };
    expect(await h.run({ pinDefaults: bad })).toBe(EXIT.ok);
  });
});
