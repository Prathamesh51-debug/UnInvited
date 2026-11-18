import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig } from '../src/config.js';

const base = path.resolve(os.tmpdir(), 'cfg-auth-base');
const crypt = { alias: 'crypt', transport: 'stdio', command: 'node', args: ['a.js'], identityDir: 'srv/crypt' };
const mk = (o: Record<string, unknown> = {}) => JSON.stringify({ version: 1, servers: [crypt], ...o });

describe('config authority and resources', () => {
  it('defaults to required authority and no resources', () => {
    const c = parseConfig(mk(), base);
    expect(c.authority).toBe('required');
    expect(c.resources).toEqual({});
  });

  it('accepts authority off', () => {
    expect(parseConfig(mk({ authority: 'off' }), base).authority).toBe('off');
  });

  it('accepts a valid mapping and returns it', () => {
    const resources = { crypt: { read_file: { arg: 'path' }, 'list.files-2': { arg: '_prefix' } } };
    expect(parseConfig(mk({ resources }), base).resources).toEqual(resources);
  });

  it.each([
    ['bad authority value', { authority: 'maybe' }],
    ['unknown top-level key', { extra: 1 }],
    ['unknown alias', { resources: { nope: { t: { arg: 'path' } } } }],
    ['bad alias shape', { resources: { 'Bad-Alias': { t: { arg: 'path' } } } }],
    ['unknown key in entry', { resources: { crypt: { t: { arg: 'path', more: 1 } } } }],
    ['missing arg', { resources: { crypt: { t: {} } } }],
    ['bad arg', { resources: { crypt: { t: { arg: '1path' } } } }],
    ['arg too long', { resources: { crypt: { t: { arg: 'a'.repeat(65) } } } }],
    ['bad tool name', { resources: { crypt: { 'bad name': { arg: 'path' } } } }],
    ['empty tool name', { resources: { crypt: { '': { arg: 'path' } } } }],
    ['tool name too long', { resources: { crypt: { ['t'.repeat(101)]: { arg: 'path' } } } }],
  ])('rejects %s', (_n, extra) => {
    expect(() => parseConfig(mk(extra), base)).toThrow(ConfigError);
  });
});
