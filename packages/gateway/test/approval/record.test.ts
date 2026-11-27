import { describe, expect, it } from 'vitest';
import {
  argNamesOf,
  buildRecord,
  createRequestKeyer,
  newRequestId,
  redactPreview,
} from '../../src/approval/record.js';
import type { CallContext } from '../../src/decision.js';

const settings = { holdMs: 15000, graceMs: 60000 };
const ctx = (args: unknown): CallContext => ({ alias: 'crypt', tool: 'read_file', args, fingerprint: 'fp1' });
const base = (c: CallContext, rule: { tool: string; preview?: boolean }, resource?: string) =>
  buildRecord({ ctx: c, rule, settings, scope: 'ws', resource, nowMs: 1000, argsDigest: 'd' });

describe('newRequestId', () => {
  it('is 128 bits of hex and differs between calls', () => {
    const a = newRequestId();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(newRequestId()).not.toBe(a);
  });
});

describe('argNamesOf', () => {
  it('returns sorted own top-level names and ignores non-objects', () => {
    expect(argNamesOf({ b: 1, a: 2 })).toEqual(['a', 'b']);
    expect(argNamesOf('x')).toEqual([]);
    expect(argNamesOf([1, 2])).toEqual([]);
    expect(argNamesOf(null)).toEqual([]);
  });
  it('drops names that fail the filter and caps at 32', () => {
    expect(argNamesOf({ 'bad name': 1, 'a\nb': 1, ok: 1, ['x'.repeat(65)]: 1 })).toEqual(['ok']);
    const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`n${String(i).padStart(2, '0')}`, i]));
    expect(argNamesOf(many)).toHaveLength(32);
  });
});

describe('buildRecord', () => {
  it('carries names only and no preview unless the rule opts in', () => {
    const r = base(ctx({ path: '/case/42/notes.md', body: 'hunter2hunter2' }), { tool: 'crypt/*' }, '/case/42/notes.md');
    expect(r.argNames).toEqual(['body', 'path']);
    expect(r.preview).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain('hunter2');
    expect(r).toMatchObject({ state: 'held', scope: 'ws', alias: 'crypt', tool: 'read_file', fingerprint: 'fp1' });
    expect(r.holdUntilMs).toBe(16000);
    expect(r.graceUntilMs).toBe(76000);
    expect(r.id).toMatch(/^[0-9a-f]{32}$/);
  });
  it('adds a preview when the rule sets preview', () => {
    const r = base(ctx({ path: 'hello world' }), { tool: 'crypt/*', preview: true });
    expect(r.preview).toEqual({ path: 'hell… (11 chars)' });
  });
  it('cuts the resource to 256 characters', () => {
    const r = base(ctx({}), { tool: 'crypt/*' }, `/${'a'.repeat(400)}`);
    expect(r.resource).toHaveLength(256);
  });
  it('omits resource and ownerPid when absent and keeps them when given', () => {
    expect('resource' in base(ctx({}), { tool: 'crypt/*' })).toBe(false);
    const r = buildRecord({ ctx: ctx({}), rule: { tool: 'crypt/*' }, settings, scope: 's', resource: '/x', nowMs: 0, argsDigest: 'd', id: 'fixed', ownerPid: 7 });
    expect(r).toMatchObject({ id: 'fixed', ownerPid: 7, resource: '/x' });
  });
});

describe('redactPreview', () => {
  it('shows first 4 characters and length of an ordinary string', () => {
    expect(redactPreview({ q: 'find the invoice' })).toEqual({ q: 'find… (16 chars)' });
  });
  it('shows only the length of short strings', () => {
    expect(redactPreview({ q: 'abcd' })).toEqual({ q: '(4 chars)' });
  });
  it('shows only the length of token-like and encoded strings', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.payload.sig';
    const hex = 'a'.repeat(40);
    const b64 = 'QUJDREVGR0hJSktMTU5PUA==';
    const out = redactPreview({ a: jwt, b: hex, c: b64, d: 'ghp_abc def' });
    expect(out).toEqual({
      a: `(${jwt.length} chars)`,
      b: '(40 chars)',
      c: `(${b64.length} chars)`,
      d: '(11 chars)',
    });
  });
  it('shows only the length of long strings and of secret-named arguments', () => {
    const long = 'word '.repeat(20);
    const out = redactPreview({ text: long, password: 'correct horse', apiKey: 'short one' });
    expect(out).toEqual({ text: `(${long.length} chars)`, password: '(13 chars)', apiKey: '(9 chars)' });
  });
  it('shows type names for other values', () => {
    expect(redactPreview({ n: 42, b: true, z: null, l: [1], o: { s: 'secret' } })).toEqual({
      n: 'number', b: 'boolean', z: 'null', l: 'array', o: 'object',
    });
  });
  it('limits to 16 arguments, bounds each value, and neutralizes control characters', () => {
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${String(i).padStart(2, '0')}`, 'value here']));
    expect(Object.keys(redactPreview(many))).toHaveLength(16);
    expect(redactPreview({ q: '\u001b[31mred text' }).q).toBe('?[31… (13 chars)');
    for (const v of Object.values(redactPreview({ q: 'x y z w v u t' }))) expect(v.length).toBeLessThanOrEqual(40);
  });
  it('never contains a value longer than 4 characters', () => {
    const values = ['plain sentence here', 'another ordinary line', 'ab cd ef gh ij'];
    const out = JSON.stringify(redactPreview(Object.fromEntries(values.map((v, i) => [`a${i}`, v]))));
    for (const v of values) expect(out).not.toContain(v.slice(0, 5));
  });
  it('returns an empty object for non-object arguments', () => {
    expect(redactPreview('x')).toEqual({});
    expect(redactPreview(undefined)).toEqual({});
  });
});

describe('createRequestKeyer', () => {
  it('gives the same digest for key-reordered arguments and a different one for changed values', () => {
    const k = createRequestKeyer();
    expect(k.argsDigest({ a: 1, b: 2 })).toBe(k.argsDigest({ b: 2, a: 1 }));
    expect(k.argsDigest({ a: 1 })).not.toBe(k.argsDigest({ a: 2 }));
    expect(k.argsDigest({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });
  it('is keyed: two gates disagree, and a fixed key is reproducible', () => {
    const args = { path: '/case/42/x' };
    expect(createRequestKeyer().argsDigest(args)).not.toBe(createRequestKeyer().argsDigest(args));
    const key = Buffer.alloc(32, 7);
    expect(createRequestKeyer(key).argsDigest(args)).toBe(createRequestKeyer(key).argsDigest(args));
  });
  it('does not contain the argument values or a plain hash of them', () => {
    const d = createRequestKeyer().argsDigest({ secret: 'hunter2' });
    expect(d).not.toContain('hunter2');
  });
  it('keyOf changes with alias, tool, fingerprint, resource, and arguments', () => {
    const k = createRequestKeyer();
    const c = ctx({ p: 1 });
    const key = k.keyOf(c, '/a');
    expect(k.keyOf({ ...c }, '/a')).toBe(key);
    expect(k.keyOf({ ...c, alias: 'x' }, '/a')).not.toBe(key);
    expect(k.keyOf({ ...c, tool: 'x' }, '/a')).not.toBe(key);
    expect(k.keyOf({ ...c, fingerprint: 'fp2' }, '/a')).not.toBe(key);
    expect(k.keyOf(c, '/b')).not.toBe(key);
    expect(k.keyOf(c, undefined)).not.toBe(key);
    expect(k.keyOf(ctx({ p: 2 }), '/a')).not.toBe(key);
  });
  it('never matches itself for arguments that cannot be canonicalized', () => {
    const k = createRequestKeyer();
    const c = ctx({ n: Number.NaN });
    expect(k.keyOf(c, '/a')).not.toBe(k.keyOf(c, '/a'));
  });
});
