import os from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig } from '../src/config.js';

const base = path.resolve(os.tmpdir(), 'cfg-guards-prop-base');
const servers = [
  { alias: 'crypt', transport: 'stdio', command: 'node', args: ['a.js'], identityDir: 'srv/crypt' },
  { alias: 'mail', transport: 'stdio', command: 'npx' },
  { alias: 'github', transport: 'http', url: 'https://example.com' },
];
const mk = (o: Record<string, unknown>) => JSON.stringify({ version: 1, servers, ...o });

const aliasArb = fc.constantFrom('crypt', 'mail', 'github');
const toolArb = fc.oneof(fc.constant('*'), fc.stringMatching(/^[A-Za-z0-9_.-]{1,30}$/));
const patternArb = fc.tuple(aliasArb, toolArb).map(([a, t]) => `${a}/${t}`);
const patternsArb = (max: number) => fc.array(patternArb, { maxLength: max });
const hostArb = fc.stringMatching(/^[a-z0-9]([a-z0-9.-]{0,30}[a-z0-9])?$/);

const validTaint = fc.record(
  {
    mode: fc.constantFrom('approve', 'deny'),
    sources: patternsArb(30),
    sinks: patternsArb(30),
    allowAfterTaint: patternsArb(30),
    unlabeled: fc.constantFrom('ignore', 'sink'),
    presets: fc.subarray(['github']),
  },
  { requiredKeys: ['mode'] },
);
const validSecret = fc.record(
  { enabled: fc.boolean(), allowTools: patternsArb(50) },
  { requiredKeys: ['enabled'] },
);
const validLink = fc.record(
  {
    mode: fc.constantFrom('off', 'images', 'images-and-queries'),
    allowHosts: fc.array(hostArb, { maxLength: 100 }),
  },
  { requiredKeys: [] },
);

const many = (n: number, v: string) => Array.from({ length: n }, () => v);

type Bad = ['taint' | 'secretGuard' | 'linkGuard', Record<string, unknown>];
const invalidArb: fc.Arbitrary<Bad> = fc.oneof(
  fc.constantFrom<Bad>(
    ['taint', { sources: [] }],
    ['taint', { mode: 'allow' }],
    ['taint', { mode: 'deny', extra: 1 }],
    ['taint', { mode: 'deny', unlabeled: 'block' }],
    ['taint', { mode: 'deny', sources: ['nope/read'] }],
    ['taint', { mode: 'deny', sinks: ['crypt'] }],
    ['taint', { mode: 'deny', allowAfterTaint: ['crypt/a\0b'] }],
    ['taint', { mode: 'deny', sinks: ['crypt/' + 'x'.repeat(200)] }],
    ['taint', { mode: 'deny', sources: many(201, 'crypt/*') }],
    ['taint', { mode: 'deny', sources: many(100, 'crypt/*'), sinks: many(50, 'mail/*'), allowAfterTaint: many(51, 'crypt/a') }],
    ['taint', { mode: 'deny', presets: ['nonesuch'] }],
    ['taint', { mode: 'deny', presets: ['slack'] }],
    ['taint', { mode: 'deny', presets: ['x\0'] }],
    ['secretGuard', {}],
    ['secretGuard', { enabled: 'yes' }],
    ['secretGuard', { enabled: true, extra: 1 }],
    ['secretGuard', { enabled: true, allowTools: many(51, 'crypt/a') }],
    ['secretGuard', { enabled: true, allowTools: ['ghost/*'] }],
    ['secretGuard', { enabled: true, allowTools: ['crypt/a\0'] }],
    ['linkGuard', { mode: 'all' }],
    ['linkGuard', { extra: true }],
    ['linkGuard', { allowHosts: ['Example.COM'] }],
    ['linkGuard', { allowHosts: ['a\0b'] }],
    ['linkGuard', { allowHosts: ['a'.repeat(201)] }],
    ['linkGuard', { allowHosts: many(101, 'cdn.example.com') }],
    ['linkGuard', { allowHosts: 'cdn.example.com' }],
  ),
  // any unknown key on a valid section
  fc
    .tuple(
      fc.constantFrom('taint', 'secretGuard', 'linkGuard'),
      fc.stringMatching(/^[a-z]{3,10}$/).filter((k) => !['mode', 'sources', 'sinks', 'allowAfterTaint', 'unlabeled', 'presets', 'enabled', 'allowTools', 'allowHosts'].includes(k)),
    )
    .map(([s, k]): Bad => [
      s,
      { ...(s === 'taint' ? { mode: 'deny' } : s === 'secretGuard' ? { enabled: true } : {}), [k]: 1 },
    ]),
);

describe('response-guards config', () => {
  // Feature: response-guards, Property 1: Guard config validation
  it('Property 1: valid guard sections parse with defaults, invalid ones throw ConfigError', () => {
    // Validates: Requirements 1.2-1.9, 5.2, 5.3, 9.2-9.4
    fc.assert(
      fc.property(fc.option(validTaint, { nil: undefined }), fc.option(validSecret, { nil: undefined }), fc.option(validLink, { nil: undefined }), (taint, secretGuard, linkGuard) => {
        const c = parseConfig(mk({ ...(taint && { taint }), ...(secretGuard && { secretGuard }), ...(linkGuard && { linkGuard }) }), base);
        expect(c.taint === undefined).toBe(taint === undefined);
        expect(c.secretGuard === undefined).toBe(secretGuard === undefined);
        expect(c.linkGuard === undefined).toBe(linkGuard === undefined);
        if (taint && c.taint) {
          expect(c.taint.mode).toBe(taint.mode);
          expect(c.taint.unlabeled).toBe(taint.unlabeled ?? 'ignore');
          expect(c.taint.sources).toEqual(taint.sources ?? []);
          expect(c.taint.sinks).toEqual(taint.sinks ?? []);
          expect(c.taint.allowAfterTaint).toEqual(taint.allowAfterTaint ?? []);
          expect(c.taint.presets).toEqual(taint.presets ?? []);
        }
        if (secretGuard && c.secretGuard) {
          expect(c.secretGuard.enabled).toBe(secretGuard.enabled);
          expect(c.secretGuard.allowTools).toEqual(secretGuard.allowTools ?? []);
        }
        if (linkGuard && c.linkGuard) {
          expect(c.linkGuard.mode).toBe(linkGuard.mode ?? 'images');
          expect(c.linkGuard.allowHosts).toEqual(linkGuard.allowHosts ?? []);
        }
      }),
    );
    fc.assert(
      fc.property(invalidArb, ([section, value]) => {
        expect(() => parseConfig(mk({ [section]: value }), base)).toThrow(ConfigError);
      }),
    );
  });
});
