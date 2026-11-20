import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { hostAllowed } from '../src/hosts.js';

const NAMES = [
  'example.com',
  'evil-example.com',
  'example.com.evil.net',
  'xexample.com',
  'a.example.com',
  'localhost',
  '127.0.0.1',
  '[::1]',
  '[2001:db8::1]',
] as const;

const nameArb = fc.constantFrom(...NAMES);
const portArb = fc.option(fc.integer({ min: 0, max: 65535 }), { nil: undefined });
const entryArb = fc.record({ name: nameArb, port: portArb });

const mixCase = (s: string, bits: boolean[]): string =>
  [...s].map((c, i) => (bits[i % Math.max(1, bits.length)] ? c.toUpperCase() : c.toLowerCase())).join('');

describe('hosts property', () => {
  // Feature: scenarios-dashboard, Property 3: Host allow-list matching
  it('Property 3: hostAllowed matches exactly on hostname (case-insensitive) and on port when the entry has one', () => {
    fc.assert(
      fc.property(
        fc.array(entryArb, { maxLength: 4 }),
        nameArb,
        portArb,
        fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
        fc.boolean(),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
        (entries, name, port, caseBits, trailingDot, entryCaseBits) => {
          const host = mixCase(name, caseBits) + (trailingDot && !name.startsWith('[') ? '.' : '') + (port === undefined ? '' : `:${port}`);
          const list = entries.map((e) => mixCase(e.name, entryCaseBits) + (e.port === undefined ? '' : `:${e.port}`));
          const expected = entries.some((e) => e.name === name && (e.port === undefined || e.port === port));
          expect(hostAllowed(host, list)).toBe(expected);
        },
      ),
    );
  });

  // Feature: scenarios-dashboard, Property 3: Host allow-list matching
  it('Property 3: absent or malformed Host headers are never allowed, whatever the list holds', () => {
    const badChar = fc.constantFrom(' ', '@', '/', '\\', '?', '#', '%', ',', '\t', '\u0000');
    fc.assert(
      fc.property(
        fc.array(entryArb, { maxLength: 4 }),
        nameArb,
        badChar,
        fc.nat({ max: 12 }),
        (entries, name, bad, at) => {
          const list = entries.map((e) => e.name + (e.port === undefined ? '' : `:${e.port}`));
          const pos = Math.min(at, name.length);
          const malformed = name.slice(0, pos) + bad + name.slice(pos);
          expect(hostAllowed(undefined, list)).toBe(false);
          expect(hostAllowed('', list)).toBe(false);
          expect(hostAllowed(malformed, list)).toBe(false);
          expect(hostAllowed(`${name}:65536`, [name])).toBe(false);
          expect(hostAllowed(`${name}:`, [name])).toBe(false);
        },
      ),
    );
  });

  // Feature: scenarios-dashboard, Property 3: Host allow-list matching
  it('Property 3: a lookalike host never matches a different entry', () => {
    fc.assert(
      fc.property(fc.constantFrom('example.com', 'localhost'), fc.constantFrom('evil-', 'x', 'evil.', 'www'), (base, prefix) => {
        expect(hostAllowed(prefix + base, [base])).toBe(false);
        expect(hostAllowed(`${base}.evil.net`, [base])).toBe(false);
        expect(hostAllowed(`${base}@evil.net`, [base])).toBe(false);
      }),
    );
  });
});
