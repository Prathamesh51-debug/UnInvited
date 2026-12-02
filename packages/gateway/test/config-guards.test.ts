import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, parseConfig } from '../src/config.js';

const base = path.resolve(os.tmpdir(), 'cfg-guards-base');
const crypt = { alias: 'crypt', transport: 'stdio', command: 'node', args: ['a.js'], identityDir: 'srv/crypt' };
const mk = (o: Record<string, unknown> = {}) => JSON.stringify({ version: 1, servers: [crypt], ...o });

describe('guard config examples', () => {
  it('absent sections stay absent (1.1, 5.1, 9.1)', () => {
    const c = parseConfig(mk(), base);
    expect(c.taint).toBeUndefined();
    expect(c.secretGuard).toBeUndefined();
    expect(c.linkGuard).toBeUndefined();
    expect('taint' in c || 'secretGuard' in c || 'linkGuard' in c).toBe(false);
  });

  it('applies defaults to minimal sections', () => {
    const c = parseConfig(
      mk({ taint: { mode: 'approve' }, secretGuard: { enabled: false }, linkGuard: {} }),
      base,
    );
    expect(c.taint).toEqual({ mode: 'approve', sources: [], sinks: [], allowAfterTaint: [], unlabeled: 'ignore', presets: [] });
    expect(c.secretGuard).toEqual({ enabled: false, allowTools: [] });
    expect(c.linkGuard).toEqual({ mode: 'images', allowHosts: [] });
  });

  it('accepts limits exactly: 200 patterns, 50 allowTools, 100 hosts', () => {
    const c = parseConfig(
      mk({
        taint: { mode: 'deny', sources: Array(100).fill('crypt/*'), sinks: Array(50).fill('crypt/a'), allowAfterTaint: Array(50).fill('crypt/b') },
        secretGuard: { enabled: true, allowTools: Array(50).fill('crypt/*') },
        linkGuard: { mode: 'images-and-queries', allowHosts: Array(100).fill('cdn.example.com') },
      }),
      base,
    );
    expect(c.taint?.sources).toHaveLength(100);
    expect(c.secretGuard?.allowTools).toHaveLength(50);
    expect(c.linkGuard?.allowHosts).toHaveLength(100);
  });

  it('rejects unknown alias and unknown preset', () => {
    expect(() => parseConfig(mk({ taint: { mode: 'deny', sinks: ['ghost/*'] } }), base)).toThrow(/unknown alias: ghost/);
    expect(() => parseConfig(mk({ taint: { mode: 'deny', presets: ['nonesuch'] } }), base)).toThrow(/unknown preset/);
    expect(() => parseConfig(mk({ taint: { mode: 'deny', presets: ['slack'] } }), base)).toThrow(/needs a server/);
  });

  it('a malformed section fails at load with ConfigError (12.5)', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'cfg-guards-'));
    try {
      const f = path.join(dir, 'uninvited.config.json');
      await writeFile(f, mk({ taint: { mode: 'sometimes' } }));
      await expect(loadConfig(f)).rejects.toThrow(ConfigError);
      await writeFile(f, mk({ linkGuard: { mode: 'images', allowHosts: ['EVIL.com'] } }));
      await expect(loadConfig(f)).rejects.toThrow(ConfigError);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
