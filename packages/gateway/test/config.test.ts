import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, parseConfig } from '../src/config.js';

const base = path.resolve(os.tmpdir(), 'cfg-base');
const crypt = { alias: 'crypt', transport: 'stdio', command: 'node', args: ['a.js'], identityDir: 'srv/crypt' };
const mk = (o: Record<string, unknown> = {}) => JSON.stringify({ version: 1, servers: [crypt], ...o });
const srv = (i: number) => ({ ...crypt, alias: `s${i}` });

describe('parseConfig', () => {
  it('accepts a valid config and applies defaults and path resolution', () => {
    const c = parseConfig(
      mk({ servers: [crypt, { alias: 'docs', transport: 'stdio', command: 'npx.cmd' }, { alias: 'web', transport: 'http', url: 'http://x' }] }),
      base,
    );
    expect(c.baseDir).toBe(base);
    expect(c.lockfile).toBe(path.resolve(base, 'uninvited.lock'));
    expect(c.auditLog).toBe(path.resolve(base, '.uninvited/audit.jsonl'));
    expect(c.servers).toHaveLength(3);
    expect(c.servers[1]).toMatchObject({ alias: 'docs', args: [] });
  });
  it('round-trips http headers', () => {
    const headers = { Authorization: 'env:TOKEN', 'X-A': 'b' };
    const c = parseConfig(mk({ servers: [{ alias: 'web', transport: 'http', url: 'https://x', headers }] }), base);
    expect(c.servers[0]).toMatchObject({ transport: 'http', headers });
  });
  it('defaults and resolves usageDir and revocationDir', () => {
    const d = parseConfig(mk(), base);
    expect(d.usageDir).toBe(path.resolve(base, '.uninvited/usage'));
    expect(d.revocationDir).toBe(path.resolve(base, '.uninvited'));
    const c = parseConfig(mk({ usageDir: 'u', revocationDir: 'sub' }), base);
    expect(c.usageDir).toBe(path.resolve(base, 'u'));
    expect(c.revocationDir).toBe(path.resolve(base, 'sub'));
  });
  it('resolves explicit lockfile and auditLog against the config directory', () => {
    const c = parseConfig(mk({ lockfile: 'sub/l.lock', auditLog: 'a.jsonl' }), base);
    expect(c.lockfile).toBe(path.resolve(base, 'sub/l.lock'));
    expect(c.auditLog).toBe(path.resolve(base, 'a.jsonl'));
  });
  const bad: [string, string][] = [
    ['unknown top key', mk({ extra: 1 })],
    ['unknown server key', mk({ servers: [{ ...crypt, extra: 1 }] })],
    ['duplicate alias', mk({ servers: [crypt, crypt] })],
    ['bad alias (underscore)', mk({ servers: [{ ...crypt, alias: 'a_b' }] })],
    ['bad alias (uppercase)', mk({ servers: [{ ...crypt, alias: 'Crypt' }] })],
    ['zero servers', mk({ servers: [] })],
    ['21 servers', mk({ servers: Array.from({ length: 21 }, (_, i) => srv(i)) })],
    ['65 args', mk({ servers: [{ ...crypt, args: Array.from({ length: 65 }, () => 'x') }] })],
    ['stdio without identityDir or npx', mk({ servers: [{ alias: 'x', transport: 'stdio', command: 'node' }] })],
    ['over 256 KiB', mk({ lockfile: 'a'.repeat(256 * 1024) })],
    ['invalid JSON', '{not json'],
  ];
  it.each(bad)('rejects %s', (_n, text) => {
    expect(() => parseConfig(text, base)).toThrow(ConfigError);
  });
  it('accepts 20 servers and 64 args', () => {
    const servers = Array.from({ length: 20 }, (_, i) => ({ ...srv(i), args: Array.from({ length: 64 }, () => 'x') }));
    expect(parseConfig(mk({ servers }), base).servers).toHaveLength(20);
  });
});

describe('loadConfig', () => {
  it('uses the config file directory as baseDir', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'uninvited-cfg-'));
    try {
      const f = path.join(dir, 'uninvited.config.json');
      await writeFile(f, mk());
      const c = await loadConfig(f);
      expect(c.baseDir).toBe(path.resolve(dir));
      expect(c.lockfile).toBe(path.resolve(dir, 'uninvited.lock'));
      await expect(loadConfig(path.join(dir, 'missing.json'))).rejects.toThrow(ConfigError);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
describe('parseConfig approvals', () => {
  it('defaults approvals and approvalDir, and resolves approvalDir', () => {
    const c = parseConfig(mk(), base);
    expect(c.approvals).toEqual({ rules: [], holdMs: 15000, graceMs: 60000, maxPending: 20 });
    expect(c.approvalDir).toBe(path.resolve(base, '.uninvited/approvals'));
  });
  it('reads a valid approvals section and rejects an invalid one', () => {
    const c = parseConfig(mk({ approvals: { rules: [{ tool: 'crypt/*' }], holdMs: 2000 } }), base);
    expect(c.approvals?.rules).toEqual([{ tool: 'crypt/*' }]);
    expect(c.approvals?.holdMs).toBe(2000);
    expect(() => parseConfig(mk({ approvals: { holdMs: 1 } }), base)).toThrow(/approvals: number_out_of_bounds/);
  });
});
