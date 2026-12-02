import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { createCryptFilesServer } from '@uninvited/demo-servers';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
import { runInit } from '../src/init.js';
import type { UpstreamConnector } from '../src/upstream.js';
import type { StdioServerConfig } from '../src/config.js';
import { npxPinWarning, suggestIdentityDir } from '../src/pin-defaults.js';
import type { PinFs } from '../src/pin-defaults.js';

const stdio = (command: string, args: string[], extra: Partial<StdioServerConfig> = {}): StdioServerConfig => ({
  alias: 'srv',
  transport: 'stdio',
  command,
  args,
  ...extra,
});

async function withTmp(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'uninvited-pin-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('suggestIdentityDir', () => {
  it('picks the nearest ancestor with a package.json below the workspace root', async () => {
    await withTmp(async (root) => {
      await mkdir(path.join(root, 'servers', 'a', 'src'), { recursive: true });
      await writeFile(path.join(root, 'servers', 'a', 'package.json'), '{}');
      await writeFile(path.join(root, 'servers', 'a', 'src', 'main.js'), '');
      const r = await suggestIdentityDir(stdio('node', ['servers/a/src/main.js']), root);
      expect(r).toEqual({ ok: true, dir: 'servers/a' });
    });
  });

  it('falls back to the script directory when no package.json is below the root', async () => {
    await withTmp(async (root) => {
      await mkdir(path.join(root, 'srv'), { recursive: true });
      await writeFile(path.join(root, 'package.json'), '{}');
      await writeFile(path.join(root, 'srv', 'main.js'), '');
      const r = await suggestIdentityDir(stdio('node', ['srv/main.js']), root);
      expect(r).toEqual({ ok: true, dir: 'srv' });
    });
  });

  it('returns reason codes for non-node, remote, missing, and escaping scripts', async () => {
    await withTmp(async (root) => {
      await writeFile(path.join(root, 'main.js'), '');
      const reason = async (s: Parameters<typeof suggestIdentityDir>[0]) => {
        const r = await suggestIdentityDir(s, root);
        return r.ok ? 'ok' : r.reason;
      };
      expect(await reason({ alias: 'h', transport: 'http', url: 'https://example.com/mcp' })).toBe('not_stdio');
      expect(await reason(stdio('python', ['main.js']))).toBe('not_node');
      expect(await reason(stdio('node', ['-e']))).toBe('no_script');
      expect(await reason(stdio('node', ['nope.js']))).toBe('script_missing');
      expect(await reason(stdio('node', ['../x.js']))).not.toBe('ok');
    });
  });

  it('keeps an existing identityDir unchanged', async () => {
    const r = await suggestIdentityDir(stdio('node', ['x.js'], { identityDir: 'custom' }), os.tmpdir());
    expect(r).toEqual({ ok: true, dir: 'custom' });
  });

  it('refuses a directory with too many files', async () => {
    const base = path.resolve('/uninvited-many');
    const script = path.join(base, 'main.js');
    const fs: PinFs = {
      realpath: async (p) => path.resolve(p),
      kind: async (p) => {
        const abs = path.resolve(p);
        if (abs === base) return 'dir';
        if (abs === script) return 'file';
        if (path.dirname(abs) === base) return 'file';
        return undefined;
      },
      readdir: async () => Array.from({ length: 2100 }, (_, i) => `f${i}.js`),
    };
    const r = await suggestIdentityDir(stdio('node', ['main.js']), base, fs);
    expect(r).toEqual({ ok: false, reason: 'too_many_files' });
  });
});

describe('npxPinWarning', () => {
  it('warns for an unversioned or loose package and suggests a literal template', () => {
    const w = npxPinWarning(stdio('npx', ['-y', '@scope/server']));
    expect(w).toEqual({ alias: 'srv', pkg: '@scope/server', suggestion: '@scope/server@<exact version>' });
    expect(npxPinWarning(stdio('pnpm', ['dlx', 'tool@latest']))?.pkg).toBe('tool');
  });

  it('does not warn for an exact version, including scoped packages', () => {
    expect(npxPinWarning(stdio('npx', ['-y', '@scope/server@1.2.3']))).toBeUndefined();
    expect(npxPinWarning(stdio('bunx', ['tool@2.0.0-rc.1']))).toBeUndefined();
  });

  it('carries no env value (11.7)', () => {
    const w = npxPinWarning(stdio('npx', ['tool'], { env: { API_KEY: 'super-secret-value' } }));
    expect(w).toBeDefined();
    expect(JSON.stringify(w)).not.toContain('super-secret-value');
  });
});

describe('init keeps existing files and prints warnings on stderr', () => {
  const io = () => {
    const r = { out: '', err: '' };
    return { r, io: { stdout: (s: string) => (r.out += s), stderr: (s: string) => (r.err += s) } };
  };

  it('never overwrites an existing config without --force (10.6)', async () => {
    await withTmp(async (dir) => {
      const cfg = path.join(dir, 'uninvited.config.json');
      await writeFile(cfg, '{"mine":true}');
      const { r, io: i } = io();
      const code = await runInit([], i, { cwd: dir, binPath: path.join(dir, 'bin.mjs') });
      expect(code).toBe(2);
      expect(await readFile(cfg, 'utf8')).toBe('{"mine":true}');
      expect(r.out).toBe('');
    });
  });

  it('writes a new config, with exit 0 and no warning text on stdout (11.6)', async () => {
    await withTmp(async (dir) => {
      const { r, io: i } = io();
      const code = await runInit([], i, { cwd: dir, binPath: path.join(dir, 'bin.mjs') });
      expect(code).toBe(0);
      expect(r.out).not.toContain('warning:');
    });
  });
});

describe('status prints Pin_Warnings on stderr without changing the exit code', () => {
  it('matches the exit code of the same config with a pinned package (11.6, 11.7)', async () => {
    const connector: UpstreamConnector = async () => {
      const handle = await createCryptFilesServer();
      const [a, b] = InMemoryTransport.createLinkedPair();
      await handle.server.connect(b);
      return a;
    };
    const runStatus = async (arg: string) => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'uninvited-pin-status-'));
      try {
        await mkdir(path.join(dir, 'srv'));
        await writeFile(path.join(dir, 'srv', 'x.js'), '');
        await writeFile(
          path.join(dir, 'uninvited.config.json'),
          JSON.stringify({
            version: 1,
            lockfile: 'uninvited.lock',
            auditLog: 'audit.jsonl',
            servers: [
              {
                alias: 'crypt',
                transport: 'stdio',
                command: 'npx',
                args: ['-y', arg],
                env: { API_KEY: 'super-secret-env-value' },
                identityDir: 'srv',
              },
            ],
          }),
        );
        let out = '';
        let err = '';
        const code = await runCli(
          ['status'],
          { stdout: (s) => (out += s), stderr: (s) => (err += s) },
          { connector, cwd: dir },
        );
        return { code, out, err };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    };
    const unpinned = await runStatus('some-pkg');
    const pinned = await runStatus('some-pkg@1.2.3');
    expect(unpinned.code).toBe(pinned.code);
    expect(unpinned.err).toContain('some-pkg');
    expect(unpinned.out).not.toContain('some-pkg');
    expect(pinned.err).not.toContain('warning');
    expect(unpinned.err + unpinned.out).not.toContain('super-secret-env-value');
  });
});