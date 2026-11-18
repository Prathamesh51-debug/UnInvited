import { beforeAll, describe, expect, it } from 'vitest';
import { createAuthority, InvitationError } from '../src/authority.js';
import type { Authority, AuthzRequest, Invitation, InviteSpec } from '../src/authority.js';

const NOW = new Date('2026-12-01T00:00:00Z');
const HOUR = 60 * 60 * 1000;
const FP_A = `sha256:${'a'.repeat(64)}`;
const FP_B = `sha256:${'b'.repeat(64)}`;
const SESSION_A = 'session-aaaa';
const SESSION_B = 'session-bbbb';

let auth: Authority;
let authTiny: Authority;
let keys: { priv: ReturnType<KeyPairLike['getPrivateKey']>; pub: ReturnType<KeyPairLike['getPublicKey']> };
let otherPub: ReturnType<KeyPairLike['getPublicKey']>;

interface KeyPairLike {
  getPrivateKey(): unknown;
  getPublicKey(): unknown;
}

function baseSpec(over: Partial<InviteSpec> = {}): InviteSpec {
  return {
    tools: ['crypt__read_file'],
    resourcePrefixes: ['/case/42/'],
    expiresAt: new Date(NOW.getTime() + HOUR),
    ...over,
  };
}

function req(over: Partial<AuthzRequest> = {}): AuthzRequest {
  return { server: 'crypt', tool: 'read_file', resource: '/case/42/notes.md', now: NOW, ...over };
}

function root(over: Partial<InviteSpec> = {}): Invitation {
  return auth.invite(keys.priv as never, baseSpec(over));
}

beforeAll(async () => {
  auth = await createAuthority({ now: () => NOW });
  authTiny = await createAuthority({ now: () => NOW, limitMicros: 1 });
  const b = auth.biscuit;
  const kp = new b.KeyPair(b.SignatureAlgorithm.Ed25519);
  keys = { priv: kp.getPrivateKey(), pub: kp.getPublicKey() };
  otherPub = new b.KeyPair(b.SignatureAlgorithm.Ed25519).getPublicKey();
});

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof InvitationError ? e.code : `other:${String(e)}`;
  }
  return undefined;
}

describe('invite and narrow validation', () => {
  it('rejects bad specs with the matching code', () => {
    expect(codeOf(() => root({ tools: [] }))).toBe('tools_invalid');
    expect(codeOf(() => root({ tools: ['nodoubleunderscore'] }))).toBe('tools_invalid');
    expect(codeOf(() => root({ resourcePrefixes: [] }))).toBe('prefix_invalid');
    expect(codeOf(() => root({ resourcePrefixes: ['/case/42'] }))).toBe('prefix_invalid');
    expect(codeOf(() => root({ resourcePrefixes: ['/a/../b/'] }))).toBe('prefix_invalid');
    expect(codeOf(() => root({ expiresAt: new Date(NOW.getTime() - 1) }))).toBe('expiry_invalid');
    expect(codeOf(() => root({ expiresAt: new Date(NOW.getTime() + 366 * 24 * HOUR) }))).toBe('expiry_invalid');
    expect(codeOf(() => root({ expiresAt: new Date(Number.NaN) }))).toBe('expiry_invalid');
    expect(codeOf(() => root({ fingerprints: { crypt__read_file: 'sha256:xyz' } }))).toBe('fingerprint_invalid');
    expect(codeOf(() => root({ session: 'short' }))).toBe('session_invalid');
    expect(codeOf(() => root({ tools: Array.from({ length: 65 }, (_, i) => `crypt__t${i}`) }))).toBe('too_many');
    expect(codeOf(() => root({ resourcePrefixes: Array.from({ length: 17 }, (_, i) => `/p${i}/`) }))).toBe('too_many');
  });

  it('rejects an empty or invalid narrowing', () => {
    const t = root();
    expect(codeOf(() => auth.narrow(t, {}))).toBe('spec_empty');
    expect(codeOf(() => auth.narrow(t, { tools: ['bad'] }))).toBe('tools_invalid');
    expect(codeOf(() => auth.narrow(t, { resourcePrefixes: ['x/'] }))).toBe('prefix_invalid');
    expect(codeOf(() => auth.narrow(t, { expiresAt: new Date(0) }))).toBe('expiry_invalid');
    expect(codeOf(() => auth.narrow(t, { session: 'no' }))).toBe('session_invalid');
    expect(codeOf(() => auth.narrow(t, { fingerprints: { crypt__read_file: 'x' } }))).toBe('fingerprint_invalid');
  });

  it('counts blocks after the authority block', () => {
    const t = root();
    expect(t.blocks).toBe(0);
    expect(auth.narrow(t, { tools: ['crypt__read_file'] }).blocks).toBe(1);
  });
});

describe('authorize reasons', () => {
  it('allows a covered call', () => {
    const r = auth.authorize(root(), req());
    expect(r).toMatchObject({ verdict: 'ALLOW', reason: 'ok', blocks: 0 });
    expect(auth.authorize(root(), req({ resource: '/case/42/' })).verdict).toBe('ALLOW');
  });

  it('denies with logic for wrong tool, prefix, sibling directory, and traversal', () => {
    const t = root();
    expect(auth.authorize(t, req({ tool: 'write_file' })).reason).toBe('logic');
    expect(auth.authorize(t, req({ server: 'mail' })).reason).toBe('logic');
    expect(auth.authorize(t, req({ resource: '/hr/salaries.csv' })).reason).toBe('logic');
    expect(auth.authorize(t, req({ resource: '/case/420/x' })).reason).toBe('logic');
    expect(auth.authorize(t, req({ resource: '/case/42' })).reason).toBe('logic');
    expect(auth.authorize(t, req({ resource: '/case/42/../../hr/x' }))).toMatchObject({
      verdict: 'DENY',
      reason: 'resource_invalid',
    });
  });

  it('denies after expiry', () => {
    const t = root();
    expect(auth.authorize(t, req({ now: new Date(NOW.getTime() + 2 * HOUR) })).reason).toBe('logic');
  });

  it('binds fingerprints', () => {
    const t = root({ fingerprints: { crypt__read_file: FP_A } });
    expect(auth.authorize(t, req({ fingerprint: FP_A })).verdict).toBe('ALLOW');
    expect(auth.authorize(t, req({ fingerprint: FP_B })).reason).toBe('logic');
    expect(auth.authorize(t, req()).reason).toBe('logic');
  });

  it('binds sessions', () => {
    const t = root({ session: SESSION_A });
    expect(auth.authorize(t, req({ session: SESSION_A })).verdict).toBe('ALLOW');
    expect(auth.authorize(t, req({ session: SESSION_B })).reason).toBe('logic');
    expect(auth.authorize(t, req()).reason).toBe('logic');
  });

  it('returns resource_invalid without calling Biscuit', () => {
    const r = auth.authorize(root(), req({ resource: 'relative/path' }));
    expect(r).toMatchObject({ verdict: 'DENY', reason: 'resource_invalid', detail: 'not_absolute' });
  });

  it('returns request_invalid for ed25519/ values and malformed fields', () => {
    const t = root();
    expect(auth.authorize(t, req({ resource: 'ed25519/x' })).reason).toBe('request_invalid');
    expect(auth.authorize(t, req({ server: 'Bad Server' })).reason).toBe('request_invalid');
    expect(auth.authorize(t, req({ tool: 'a"b' })).reason).toBe('request_invalid');
    expect(auth.authorize(t, req({ session: 'x' })).reason).toBe('request_invalid');
    expect(auth.authorize(t, req({ fingerprint: 'nope' })).reason).toBe('request_invalid');
  });

  it('returns error when the Biscuit time limit is hit', () => {
    const t = authTiny.invite(keys.priv as never, baseSpec());
    const r = authTiny.authorize(t, req());
    expect(r).toMatchObject({ verdict: 'DENY', reason: 'error' });
  });
});

describe('serialize and parse', () => {
  it('round-trips a narrowed token', () => {
    const t = auth.narrow(root(), { resourcePrefixes: ['/case/42/a/'] });
    const back = auth.parse(auth.serialize(t), keys.pub as never);
    expect(back.blocks).toBe(1);
    expect(auth.authorize(back, req({ resource: '/case/42/a/x' })).verdict).toBe('ALLOW');
    expect(auth.authorize(back, req({ resource: '/case/42/b/x' })).verdict).toBe('DENY');
  });

  it('rejects tampered, truncated, and wrong-key tokens', () => {
    const text = auth.serialize(root());
    const mid = Math.floor(text.length / 2);
    const tampered = `${text.slice(0, mid)}${text[mid] === 'A' ? 'B' : 'A'}${text.slice(mid + 1)}`;
    expect(codeOf(() => auth.parse(tampered, keys.pub as never))).toBe('token_invalid');
    expect(codeOf(() => auth.parse(text.slice(0, 20), keys.pub as never))).toBe('token_invalid');
    expect(codeOf(() => auth.parse('', keys.pub as never))).toBe('token_invalid');
    expect(codeOf(() => auth.parse(text, otherPub as never))).toBe('token_invalid');
  });
});

describe('narrowing only removes authority', () => {
  it('leaves the parent usable after narrow', () => {
    const parent = root();
    const child = auth.narrow(parent, { resourcePrefixes: ['/case/42/a/'] });
    expect(auth.authorize(parent, req({ resource: '/case/42/b/x' })).verdict).toBe('ALLOW');
    expect(auth.authorize(child, req({ resource: '/case/42/b/x' })).verdict).toBe('DENY');
  });

  it('narrows tools, and a tool outside the parent stays denied', () => {
    const child = auth.narrow(root(), { tools: ['crypt__read_file', 'crypt__delete_all'] });
    expect(auth.authorize(child, req()).verdict).toBe('ALLOW');
    expect(auth.authorize(child, req({ tool: 'delete_all' })).verdict).toBe('DENY');
    const none = auth.narrow(root(), { tools: ['crypt__list_files'] });
    expect(auth.authorize(none, req()).verdict).toBe('DENY');
  });

  it('a prefix outside the parent does not widen', () => {
    const child = auth.narrow(root(), { resourcePrefixes: ['/'] });
    expect(auth.authorize(child, req({ resource: '/hr/x' })).verdict).toBe('DENY');
    expect(auth.authorize(child, req()).verdict).toBe('ALLOW');
  });

  it('narrows by fingerprint, session, and expiry', () => {
    const fpTok = auth.narrow(root(), { fingerprints: { crypt__read_file: FP_A } });
    expect(auth.authorize(fpTok, req({ fingerprint: FP_A })).verdict).toBe('ALLOW');
    expect(auth.authorize(fpTok, req({ fingerprint: FP_B })).verdict).toBe('DENY');
    const sess = auth.narrow(root(), { session: SESSION_A });
    expect(auth.authorize(sess, req({ session: SESSION_A })).verdict).toBe('ALLOW');
    expect(auth.authorize(sess, req({ session: SESSION_B })).verdict).toBe('DENY');
    const short = auth.narrow(root(), { expiresAt: new Date(NOW.getTime() + 60_000) });
    expect(auth.authorize(short, req({ now: new Date(NOW.getTime() + 120_000) })).verdict).toBe('DENY');
  });

  it('a later expiresAt in narrow does not extend the parent', () => {
    const child = auth.narrow(root(), { expiresAt: new Date(NOW.getTime() + 100 * HOUR) });
    expect(auth.authorize(child, req({ now: new Date(NOW.getTime() + 2 * HOUR) })).verdict).toBe('DENY');
  });

  it('delegatedTo changes no verdict', () => {
    const child = auth.narrow(root(), { delegatedTo: 'agent-b' });
    expect(auth.authorize(child, req()).verdict).toBe('ALLOW');
    expect(auth.authorize(child, req({ resource: '/hr/x' })).verdict).toBe('DENY');
  });

  it('a raw appended block that claims right() or prefix() grants nothing', () => {
    const b = auth.biscuit;
    const narrowed = auth.narrow(root(), { resourcePrefixes: ['/case/42/a/'] });
    const blk = new b.BlockBuilder();
    blk.addCodeWithParameters(
      'right({a}, {t}); prefix({p}); allow_prefix({p}); allow_tool({a}, {t});',
      { a: 'crypt', t: 'read_file', p: '/' },
      {},
    );
    const forged: Invitation = { raw: narrowed.raw.appendBlock(blk), blocks: 2 };
    expect(auth.authorize(forged, req({ resource: '/hr/x' })).verdict).toBe('DENY');
    expect(auth.authorize(forged, req({ resource: '/case/42/b/x' })).verdict).toBe('DENY');
    const wrongTool = auth.biscuit && auth.authorize(forged, req({ tool: 'delete_all' }));
    expect(wrongTool.verdict).toBe('DENY');
  });

  it('a forged block cannot satisfy a check by injecting request facts', () => {
    const b = auth.biscuit;
    const sessionTok = root({ session: SESSION_A });
    const blk = new b.BlockBuilder();
    blk.addCodeWithParameters('session({s});', { s: SESSION_A }, {});
    const forged: Invitation = { raw: sessionTok.raw.appendBlock(blk), blocks: 1 };
    expect(auth.authorize(forged, req({ session: SESSION_B })).verdict).toBe('DENY');
    expect(auth.authorize(forged, req()).verdict).toBe('DENY');
  });
});

describe('hostile values', () => {
  const hostile = ['a") ; right("crypt","read_file"', 'x"\n;allow if true;', ')', ';', '//', 'a\nb'];

  it('never add authority through the resource', () => {
    const t = root();
    for (const resource of hostile) {
      const r = auth.authorize(t, req({ resource: `/hr/${resource}` }));
      expect(r.verdict).toBe('DENY');
    }
  });

  it('are rejected as session or fingerprint, never interpolated', () => {
    const t = root();
    for (const v of hostile) {
      expect(auth.authorize(t, req({ session: v })).reason).toBe('request_invalid');
      expect(auth.authorize(t, req({ fingerprint: v })).reason).toBe('request_invalid');
      expect(codeOf(() => root({ session: v }))).toBe('session_invalid');
    }
  });

  it('a prefix containing quotes stays a literal string', () => {
    const t = root({ resourcePrefixes: ['/a") ;allow if true;/'] });
    expect(auth.authorize(t, req()).verdict).toBe('DENY');
    expect(auth.authorize(t, req({ resource: '/a") ;allow if true;/x' })).verdict).toBe('ALLOW');
  });

  it('detail never contains the token or key text', () => {
    const t = root();
    const text = auth.serialize(t);
    const privText = (keys.priv as { toString(): string }).toString();
    for (const r of [auth.authorize(t, req({ tool: 'nope' })), authTiny.authorize(t, req())]) {
      const blob = JSON.stringify(r);
      expect(blob).not.toContain(text);
      expect(blob).not.toContain(privText);
    }
  });
});
