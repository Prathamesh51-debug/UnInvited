import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFileRulesSource, writeApprovalSettings } from '../../src/approval/file-rules-source.js';
import { matchRule, parseApprovalSettings, printApprovalSettings, resourceOf } from '../../src/approval/rules.js';

describe('parseApprovalSettings', () => {
  it('fills defaults', () => {
    expect(parseApprovalSettings({})).toEqual({
      ok: true,
      settings: { rules: [], holdMs: 15000, graceMs: 60000, maxPending: 20 },
    });
  });
  it.each([
    [{ extra: 1 }, 'unknown_key'],
    [{ rules: [{ tool: 'a/b', x: 1 }] }, 'unknown_key'],
    [{ rules: [{ tool: 'a\u0000/b' }] }, 'nul_character'],
    [{ rules: [{ tool: 'nope' }] }, 'tool_pattern_invalid'],
    [{ rules: [{ tool: 'a/b', resourcePrefix: '/case/42' }] }, 'resource_prefix_invalid'],
    [{ rules: [{ tool: 'a/b', resourcePrefix: '/a/../b/' }] }, 'resource_prefix_invalid'],
    [{ rules: Array.from({ length: 51 }, () => ({ tool: 'a/b' })) }, 'too_many_rules'],
    [{ holdMs: 999 }, 'number_out_of_bounds'],
    [{ graceMs: 300001 }, 'number_out_of_bounds'],
    [{ maxPending: 0 }, 'number_out_of_bounds'],
    [{ maxPending: 1.5 }, 'number_out_of_bounds'],
    [[], 'settings_invalid'],
    ['{bad', 'settings_invalid'],
  ])('rejects %j as %s', (input, error) => {
    expect(parseApprovalSettings(input)).toEqual({ ok: false, error });
  });
  it('round-trips through the printer', () => {
    const s = parseApprovalSettings({
      rules: [{ tool: 'crypt/*', resourcePrefix: '/hr/', preview: true }, { tool: 'mail/send' }],
      holdMs: 2000,
    });
    if (!s.ok) throw new Error('expected ok');
    expect(parseApprovalSettings(printApprovalSettings(s.settings))).toEqual(s);
  });
});

describe('matchRule', () => {
  const rules = [
    { tool: 'crypt/read_file', resourcePrefix: '/hr/' },
    { tool: 'mail/*' },
  ];
  it('matches by tool and whole-segment prefix', () => {
    expect(matchRule(rules, 'crypt', 'read_file', '/hr/x')).toBe(rules[0]);
    expect(matchRule(rules, 'crypt', 'read_file', '/hr')).toBe(rules[0]);
    expect(matchRule(rules, 'crypt', 'read_file', '/hr2/x')).toBeUndefined();
    expect(matchRule(rules, 'crypt', 'read_file', '/case/42/x')).toBeUndefined();
    expect(matchRule(rules, 'crypt', 'other', '/hr/x')).toBeUndefined();
    expect(matchRule(rules, 'mail', 'anything', undefined)).toBe(rules[1]);
  });
  it('matches a prefix rule when the resource is unknown', () => {
    expect(matchRule(rules, 'crypt', 'read_file', undefined)).toBe(rules[0]);
  });
});

describe('resourceOf', () => {
  const res = { crypt: { read_file: { arg: 'path' } } };
  it('returns the normalized resource or undefined', () => {
    expect(resourceOf({ alias: 'crypt', tool: 'read_file', args: { path: '/a/b' } }, res)).toBe('/a/b');
    expect(resourceOf({ alias: 'crypt', tool: 'read_file', args: { path: '/a/../b' } }, res)).toBeUndefined();
    expect(resourceOf({ alias: 'crypt', tool: 'read_file', args: {} }, res)).toBeUndefined();
    expect(resourceOf({ alias: 'crypt', tool: 'other', args: { path: '/a' } }, res)).toBeUndefined();
    expect(resourceOf({ alias: 'constructor', tool: 'x', args: {} }, res)).toBeUndefined();
  });
});

describe('file rules source', () => {
  let dir: string;
  let file: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'appr-rules-'));
    file = path.join(dir, 'uninvited.config.json');
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('rejects when the file is missing, invalid JSON, or invalid settings', async () => {
    const src = createFileRulesSource(file);
    await expect(src.load()).rejects.toThrow();
    await writeFile(file, '{nope');
    await expect(src.load()).rejects.toThrow();
    await writeFile(file, JSON.stringify({ approvals: { holdMs: 1 } }));
    await expect(src.load()).rejects.toThrow('number_out_of_bounds');
  });

  it('defaults without an approvals section and re-reads after a change', async () => {
    const src = createFileRulesSource(file);
    await writeFile(file, JSON.stringify({ version: 1 }));
    expect((await src.load()).rules).toEqual([]);
    await writeFile(file, JSON.stringify({ version: 1, approvals: { rules: [{ tool: 'a/b' }], maxPending: 3 } }));
    const s = await src.load();
    expect(s.rules).toEqual([{ tool: 'a/b' }]);
    expect(s.maxPending).toBe(3);
  });

  it('writeApprovalSettings changes only the approvals key and rejects invalid settings', async () => {
    const original = { version: 1, lockfile: 'x.lock', servers: [{ alias: 'a' }] };
    await writeFile(file, JSON.stringify(original));
    const parsed = parseApprovalSettings({ rules: [{ tool: 'a/*', preview: true }] });
    if (!parsed.ok) throw new Error('expected ok');
    await writeApprovalSettings(file, parsed.settings);
    const { readFile } = await import('node:fs/promises');
    const after = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    const { approvals, ...rest } = after;
    expect(rest).toEqual(original);
    expect(parseApprovalSettings(approvals)).toEqual(parsed);
    await expect(writeApprovalSettings(file, { ...parsed.settings, holdMs: 5 })).rejects.toThrow('number_out_of_bounds');
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(after);
  });
});
