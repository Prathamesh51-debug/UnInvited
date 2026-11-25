import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createAuthority, loadOrCreateRootKey } from '@uninvited/authority';
import type { Authority, NarrowSpec } from '@uninvited/authority';
import { collectArgValues, createAuthorityCheck } from '../src/authority-check.js';
import { decideCall } from '../src/decision.js';
import type { CheckResult } from '../src/decision.js';

const SESSION = 'session-AAAA1111';
const resources = { crypt: { read_file: { arg: 'path' } } };
const identityAllow = (): CheckResult => ({ verdict: 'ALLOW', reasons: [] });

let authority: Authority;
const dirs: string[] = [];
beforeAll(async () => {
  authority = await createAuthority();
});
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function verdict(narrow: NarrowSpec, args: unknown): Promise<CheckResult> {
  const dir = await mkdtemp(path.join(tmpdir(), 'uninvited-args-'));
  dirs.push(dir);
  const keys = await loadOrCreateRootKey(authority.biscuit, dir);
  const root = authority.invite(keys.privateKey, {
    tools: ['crypt__read_file'],
    resourcePrefixes: ['/case/42/'],
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  const text = authority.serialize(authority.narrow(root, narrow));
  const check = createAuthorityCheck({
    authority,
    rootPublicKey: keys.publicKey,
    resources,
    getToken: () => text,
    session: SESSION,
    now: () => new Date(),
  });
  return decideCall({ alias: 'crypt', tool: 'read_file', args }, identityAllow, check);
}
const P = '/case/42/notes.md';

describe('argument constraints reach the authority', () => {
  const exact: NarrowSpec = { argConstraints: [{ arg: 'mode', oneOf: ['ro'] }] };
  it('allows a call whose argument matches --arg', async () => {
    expect((await verdict(exact, { path: P, mode: 'ro' })).verdict).toBe('ALLOW');
  });
  it('denies a mismatching value', async () => {
    const r = await verdict(exact, { path: P, mode: 'rw' });
    expect(r.verdict).toBe('DENY');
    expect(r.reasons).toEqual(['authority_denied']);
  });
  it('allows suffix matches regardless of case', async () => {
    const suffix: NarrowSpec = { argConstraints: [{ arg: 'who', suffix: '@example.com' }] };
    for (const who of ['a@example.com', 'A@Example.COM']) {
      expect((await verdict(suffix, { path: P, who })).verdict).toBe('ALLOW');
    }
    expect((await verdict(suffix, { path: P, who: 'a@evil.com' })).verdict).toBe('DENY');
  });
  it('denies when the constrained argument is missing', async () => {
    expect((await verdict(exact, { path: P })).verdict).toBe('DENY');
  });
  it('denies non-string values for a constrained argument', async () => {
    for (const mode of [1, true, null, ['ro'], { toString: 'ro' }]) {
      expect((await verdict(exact, { path: P, mode })).verdict).toBe('DENY');
    }
  });
  it('denies a constrained value containing control characters', async () => {
    expect((await verdict(exact, { path: P, mode: 'ro\u0000' })).verdict).toBe('DENY');
  });
  it('does not let an unrelated unusable argument deny a call', async () => {
    expect((await verdict({ resourcePrefixes: ['/case/42/'] }, { path: P, note: 'a\nb', n: 3 })).verdict).toBe('ALLOW');
  });
  it('keeps resource handling: a bad path still denies', async () => {
    expect((await verdict(exact, { path: '/hr/x', mode: 'ro' })).verdict).toBe('DENY');
  });
  it('never puts argument values in the result', async () => {
    const r = await verdict(exact, { path: P, mode: 'SECRET-VALUE' });
    expect(JSON.stringify(r)).not.toContain('SECRET-VALUE');
  });
});

describe('collectArgValues', () => {
  it('keeps only top-level strings', () => {
    expect(collectArgValues({ a: 'x', b: 1, c: { d: 'y' }, e: ['z'] })).toEqual({ a: 'x' });
    expect(collectArgValues('str')).toBeUndefined();
    expect(collectArgValues(['a'])).toBeUndefined();
  });
  it('keeps __proto__ as an own key without touching the prototype', () => {
    const out = collectArgValues(JSON.parse('{"__proto__":"x"}')) as Record<string, string>;
    expect(Object.hasOwn(out, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
  });
});
