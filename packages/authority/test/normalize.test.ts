import { describe, expect, it } from 'vitest';
import {
  MAX_RESOURCE_LENGTH,
  normalizePrefix,
  normalizeResource,
} from '../src/normalize.js';

const reason = (s: string) => {
  const r = normalizeResource(s);
  return r.ok ? 'ok' : r.reason;
};

describe('normalizeResource', () => {
  it.each(['/case/42/a.md', '/case/42/', '/'])('accepts %s unchanged', (p) => {
    expect(normalizeResource(p)).toEqual({ ok: true, path: p });
  });

  it.each([
    ['too_long', '/' + 'a'.repeat(MAX_RESOURCE_LENGTH)],
    ['control_char', '/case/\u0000x'],
    ['control_char', '/case/\nx'],
    ['backslash', '/case\\42'],
    ['encoded_separator', '/case%2F42'],
    ['encoded_separator', '/case%5c42'],
    ['encoded_separator', '/case%252F42'],
    ['encoded_separator', '/case/%2E%2e/x'],
    ['not_absolute', 'case/42/a'],
    ['not_absolute', ''],
    ['dot_segment', '/case/42/../../hr/x'],
    ['dot_segment', '/case/./x'],
    ['dot_segment', '/case/. ./x'],
    ['dot_segment', '/case/42/ '],
    ['empty_segment', '/case//x'],
    ['empty_segment', '//'],
  ])('rejects with %s: %j', (expected, p) => {
    expect(reason(p)).toBe(expected);
  });

  it('accepts a path of exactly the maximum length', () => {
    expect(reason('/' + 'a'.repeat(MAX_RESOURCE_LENGTH - 1))).toBe('ok');
    expect(reason('/' + 'a'.repeat(1024))).toBe('too_long');
  });

  it('first matching rule wins', () => {
    expect(reason('x\\..')).toBe('backslash');
  });
});

describe('normalizePrefix', () => {
  it('accepts prefixes ending in /', () => {
    expect(normalizePrefix('/case/42/')).toEqual({ ok: true, path: '/case/42/' });
    expect(normalizePrefix('/').ok).toBe(true);
  });

  it('rejects a prefix without a trailing /', () => {
    expect(normalizePrefix('/case/42').ok).toBe(false);
  });

  it('applies the resource rules', () => {
    expect(normalizePrefix('/case/../')).toEqual({ ok: false, reason: 'dot_segment' });
  });
});
