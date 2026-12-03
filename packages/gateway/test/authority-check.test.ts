import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createAuthority, loadOrCreateRootKey } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import { createAuthorityCheck, denyAllAuthority, setupAuthority, spendBudgets } from '../src/authority-check.js';
import { parseConfig } from '../src/config.js';
import { createMemoryUsageStore } from '../src/usage-store.js';

const SESSION = 'session-AAAA1111';
const resources = { crypt: { read_file: { arg: 'path' } } };

it('does not release an existing charge when a new increment fails', async () => {
  const store = createMemoryUsageStore();
  await store.increment('already-charged');
  const failing = {
    ...store,
    async increment(id: string) {
      if (id === 'already-charged') throw Error('store unavailable');
      return store.increment(id);
    },
  };
  expect(await spendBudgets(failing, [
    { revocationId: 'new-charge', maxCalls: 5 },
    { revocationId: 'already-charged', maxCalls: 5 },
  ])).toBe('error');
  expect(await store.peek('new-charge')).toBe(0);
  expect(await store.peek('already-charged')).toBe(1);
});

function cfg(authority: 'required' | 'off') {
  return parseConfig(
    JSON.stringify({
      version: 1,
      authority,
      resources,
      servers: [{ alias: 'crypt', transport: 'stdio', command: 'npx', args: [] }],
    }),
    tmpdir(),
  );
}

const dirs: string[] = [];
async function tempDir(): Promise<string> {
  const d = await mkdtemp(path.join(tmpdir(), 'uninvited-acheck-'));
  dirs.push(d);
  return d;
}
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});

let authority: Authority;
beforeAll(async () => {
  authority = await createAuthority();
});

const hour = () => new Date(Date.now() + 3_600_000);

async function setup(opts: { authority?: Authority; session?: string; spec?: Partial<Parameters<Authority['invite']>[1]> } = {}) {
  const dir = await tempDir();
  const a = opts.authority ?? authority;
  const keys = await loadOrCreateRootKey(authority.biscuit, dir);
  const token = authority.serialize(
    authority.invite(keys.privateKey, {
      tools: ['crypt__read_file'],
      resourcePrefixes: ['/case/42/'],
      expiresAt: hour(),
      ...opts.spec,
    }),
  );
  let current: string | undefined = token;
  const check = createAuthorityCheck({
    authority: a,
    rootPublicKey: keys.publicKey,
    resources,
    getToken: () => current,
    session: opts.session ?? SESSION,
    now: () => new Date(),
  });
  return {
    check,
    token,
    keys,
    dir,
    setToken: (t: string | undefined) => {
      current = t;
    },
  };
}

const call = (path_: unknown, extra: Record<string, unknown> = {}) => ({
  alias: 'crypt',
  tool: 'read_file',
  args: { path: path_, ...extra },
});

describe('authority check reasons', () => {
  it('allows a covered call and reports block count', async () => {
    const s = await setup();
    const r = await s.check(call('/case/42/notes.md'));
    expect(r.verdict).toBe('ALLOW');
    expect(r.authority).toEqual({ verdict: 'ALLOW', reason: 'ok', blocks: 0 });
  });

  it('tool_unmapped for an unmapped tool or alias', async () => {
    const s = await setup();
    const r = await s.check({ alias: 'crypt', tool: 'delete_all', args: { path: '/case/42/x' } });
    expect(r.reasons).toEqual(['tool_unmapped']);
    expect((await s.check({ alias: 'mail', tool: 'read_file', args: {} })).reasons).toEqual(['tool_unmapped']);
    expect((await s.check({ alias: 'crypt', tool: 'toString', args: {} })).reasons).toEqual(['tool_unmapped']);
  });

  it('resource_missing for absent and non-string arguments', async () => {
    const s = await setup();
    expect((await s.check({ alias: 'crypt', tool: 'read_file', args: {} })).reasons).toEqual(['resource_missing']);
    expect((await s.check({ alias: 'crypt', tool: 'read_file', args: undefined })).reasons).toEqual(['resource_missing']);
    expect((await s.check(call(42))).reasons).toEqual(['resource_missing']);
  });

  it('token_missing for undefined and empty tokens', async () => {
    const s = await setup();
    s.setToken(undefined);
    expect((await s.check(call('/case/42/a'))).reasons).toEqual(['token_missing']);
    s.setToken('');
    expect((await s.check(call('/case/42/a'))).reasons).toEqual(['token_missing']);
  });

  it('token_invalid for garbage, oversized, and wrong-key tokens', async () => {
    const s = await setup();
    s.setToken('not-a-token');
    expect((await s.check(call('/case/42/a'))).reasons).toEqual(['token_invalid']);
    s.setToken('A'.repeat(16 * 1024 + 1));
    expect((await s.check(call('/case/42/a'))).reasons).toEqual(['token_invalid']);
    const other = await setup();
    s.setToken(other.token);
    const r = await s.check(call('/case/42/a'));
    expect(r.reasons).toEqual(['token_invalid']);
    expect(r.authority?.reason).toBe('token_invalid');
  });

  it('resource_invalid for a traversal path', async () => {
    const s = await setup();
    expect((await s.check(call('/case/42/../../hr/x'))).reasons).toEqual(['resource_invalid']);
  });

  it('authority_denied when the token does not cover the call', async () => {
    const s = await setup();
    const r = await s.check(call('/hr/salaries.csv'));
    expect(r.verdict).toBe('DENY');
    expect(r.reasons).toEqual(['authority_denied']);
  });

  it('authority_error when Biscuit hits its limit', async () => {
    const limited = await createAuthority({ limitMicros: 1 });
    const s = await setup({ authority: limited });
    const r = await s.check(call('/case/42/a'));
    expect(r.reasons).toEqual(['authority_error']);
  });

  it('authority_unavailable from denyAllAuthority', async () => {
    const r = await denyAllAuthority('authority_unavailable')(call('/case/42/a'));
    expect(r.verdict).toBe('DENY');
    expect(r.reasons).toEqual(['authority_unavailable']);
    expect(r.authority?.reason).toBe('authority_unavailable');
  });

  it('uses the gateway session, never one supplied in args', async () => {
    const bound = await setup({ spec: { session: SESSION } });
    expect((await bound.check(call('/case/42/a'))).verdict).toBe('ALLOW');
    expect((await bound.check(call('/case/42/a', { session: 'other-session-9' }))).verdict).toBe('ALLOW');
    const wrong = await setup({ session: 'session-BBBB2222', spec: { session: SESSION } });
    const r = await wrong.check(call('/case/42/a', { session: SESSION }));
    expect(r.reasons).toEqual(['authority_denied']);
  });

  it('denies a fingerprint that differs from the bound one', async () => {
    const fp = `sha256:${'a'.repeat(64)}`;
    const s = await setup({ spec: { fingerprints: { crypt__read_file: fp } } });
    expect((await s.check({ ...call('/case/42/a'), fingerprint: fp })).verdict).toBe('ALLOW');
    const r = await s.check({ ...call('/case/42/a'), fingerprint: `sha256:${'b'.repeat(64)}` });
    expect(r.reasons).toEqual(['authority_denied']);
  });
});

describe('setupAuthority', () => {
  it('returns undefined when authority is off', async () => {
    expect(await setupAuthority(cfg('off'), { env: {}, keyDir: await tempDir() })).toBeUndefined();
  });

  it('returns a working check with a session and the env token', async () => {
    const dir = await tempDir();
    const keys = await loadOrCreateRootKey(authority.biscuit, dir);
    const token = authority.serialize(
      authority.invite(keys.privateKey, {
        tools: ['crypt__read_file'],
        resourcePrefixes: ['/case/42/'],
        expiresAt: hour(),
        session: SESSION,
      }),
    );
    const ok = await setupAuthority(cfg('required'), {
      env: { UNINVITED_TOKEN: token, UNINVITED_SESSION: SESSION },
      keyDir: dir,
    });
    expect(ok?.session).toBe(SESSION);
    expect((await ok!.check(call('/case/42/a'))).verdict).toBe('ALLOW');

    const random = await setupAuthority(cfg('required'), { env: { UNINVITED_TOKEN: token }, keyDir: dir });
    expect(random?.session).toMatch(/^[0-9a-f]{32}$/);
    expect((await random!.check(call('/case/42/a'))).reasons).toEqual(['authority_denied']);
  });

  it('denies everything when root.pub is missing', async () => {
    const dir = await tempDir();
    const r = await setupAuthority(cfg('required'), { env: { UNINVITED_TOKEN: 'x' }, keyDir: dir });
    expect(r).toBeDefined();
    const res = await r!.check(call('/case/42/a'));
    expect(res.reasons).toEqual(['authority_unavailable']);
  });
});
