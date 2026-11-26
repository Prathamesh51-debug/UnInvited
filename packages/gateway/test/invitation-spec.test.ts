import { describe, expect, it } from 'vitest';
import { createAuthority, loadOrCreateRootKey } from '@uninvited/authority';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SpecInputError,
  buildInvitation,
  parseArgConstraints,
  parseExpires,
  parseMaxCalls,
  parseWindow,
} from '../src/invitation-spec.js';

describe('invitation-spec parsers', () => {
  it('parses durations', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    expect(parseExpires('90m', now).toISOString()).toBe('2026-01-01T01:30:00.000Z');
    expect(() => parseExpires('0h', now)).toThrow(SpecInputError);
  });
  it('parses windows and max calls', () => {
    expect(parseWindow('09:00-17:30')).toEqual({ startMinute: 540, endMinute: 1050 });
    expect(() => parseWindow('09:00-09:00')).toThrow(SpecInputError);
    expect(parseMaxCalls('5')).toBe(5);
    expect(() => parseMaxCalls('0')).toThrow('--max-calls must be a positive integer');
  });
  it('groups argument constraints by name', () => {
    expect(parseArgConstraints(['a=1', 'a=2'], ['b=.md'])).toEqual([
      { arg: 'a', oneOf: ['1', '2'] },
      { arg: 'b', suffix: '.md' },
    ]);
    expect(parseArgConstraints([], [])).toBeUndefined();
  });
});

describe('buildInvitation', () => {
  it('adds a rules block only when rules are given', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'spec-'));
    try {
      const authority = await createAuthority({ now: () => new Date('2026-01-01T00:00:00Z') });
      const { privateKey } = await loadOrCreateRootKey(authority.biscuit, dir);
      const spec = { tools: ['a__x'], resourcePrefixes: ['/p/'], expiresAt: new Date('2026-01-02T00:00:00Z') };
      expect(buildInvitation(authority, privateKey, spec).blocks).toBe(0);
      expect(buildInvitation(authority, privateKey, spec, { maxCalls: 2 }).blocks).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});