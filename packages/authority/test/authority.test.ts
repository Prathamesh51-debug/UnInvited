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
    const forged: Invitation = { raw: narrowed.raw.appendBlock(blk), blocks: 2, revocationId: '', revocationIds: [] };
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
    const forged: Invitation = { raw: sessionTok.raw.appendBlock(blk), blocks: 1, revocationId: '', revocationIds: [] };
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

describe('argument constraints, window, budget, revocation id', () => {
  const at = (hh: number, mm = 0) => new Date(Date.UTC(2026, 11, 1, hh, mm));

  it('rejects hostile or malformed declarations', () => {
    const t = root();
    expect(codeOf(() => auth.narrow(t, { argConstraints: [{ arg: 'to', oneOf: ['a\u0000b'] }] }))).toBe('arg_invalid');
    expect(codeOf(() => auth.narrow(t, { argConstraints: [{ arg: 'to', suffix: '@x\u0085' }] }))).toBe('arg_invalid');
    expect(codeOf(() => auth.narrow(t, { argConstraints: [{ arg: 'bad name', oneOf: ['a'] }] }))).toBe('arg_invalid');
    expect(codeOf(() => auth.narrow(t, { argConstraints: [{ arg: 'to' }] }))).toBe('arg_invalid');
    expect(codeOf(() => auth.narrow(t, { argConstraints: [{ arg: 'to', oneOf: ['ed25519/ab'] }] }))).toBe('arg_invalid');
    expect(codeOf(() => auth.narrow(t, { window: { startMinute: 5, endMinute: 5 } }))).toBe('window_invalid');
    expect(codeOf(() => auth.narrow(t, { window: { startMinute: -1, endMinute: 5 } }))).toBe('window_invalid');
    expect(codeOf(() => auth.narrow(t, { window: { startMinute: 0, endMinute: 1440 } }))).toBe('window_invalid');
    expect(codeOf(() => auth.narrow(t, { maxCalls: 0 }))).toBe('budget_invalid');
    expect(codeOf(() => auth.narrow(t, { maxCalls: 2, once: true }))).toBe('budget_invalid');
    expect(codeOf(() => auth.narrow(t, { maxCalls: 3 }))).toBeUndefined();
    expect(codeOf(() => auth.narrow(t, { once: true }))).toBeUndefined();
  });

  it('exact-value constraint allows listed values only', () => {
    const t = auth.narrow(root(), { argConstraints: [{ arg: 'to', oneOf: ['a@x.com', 'b@x.com'] }] });
    expect(auth.authorize(t, req({ argValues: { to: 'a@x.com' } })).verdict).toBe('ALLOW');
    expect(auth.authorize(t, req({ argValues: { to: 'c@x.com' } })).verdict).toBe('DENY');
    expect(auth.authorize(t, req({ argValues: { to: 'A@x.com' } })).verdict).toBe('DENY');
    expect(auth.authorize(t, req()).verdict).toBe('DENY');
  });

  it('suffix constraint matches after lowercasing', () => {
    const t = auth.narrow(root(), { argConstraints: [{ arg: 'to', suffix: '@Example.COM' }] });
    expect(auth.authorize(t, req({ argValues: { to: 'Foo@EXAMPLE.com' } })).verdict).toBe('ALLOW');
    expect(auth.authorize(t, req({ argValues: { to: 'foo@example.com.evil.io' } })).verdict).toBe('DENY');
    expect(auth.authorize(t, req({ argValues: { to: 'foo@other.com' } })).verdict).toBe('DENY');
  });

  it('constraints on different arguments both apply', () => {
    const t = auth.narrow(root(), { argConstraints: [{ arg: 'a', oneOf: ['1'] }, { arg: 'b', oneOf: ['2'] }] });
    expect(auth.authorize(t, req({ argValues: { a: '1', b: '2' } })).verdict).toBe('ALLOW');
    expect(auth.authorize(t, req({ argValues: { a: '1', b: '9' } })).verdict).toBe('DENY');
    expect(auth.authorize(t, req({ argValues: { a: '9', b: '2' } })).verdict).toBe('DENY');
  });

  it('control characters and key-shaped values in argValues are request_invalid', () => {
    const t = root();
    for (const v of ['a\u0000', 'a\u001f', 'a\u007f', 'a\u0085', 'ed25519/zz', 'ED25519/zz']) {
      expect(auth.authorize(t, req({ argValues: { to: v } })).reason).toBe('request_invalid');
    }
    expect(auth.authorize(t, req({ argValues: { 'bad name': 'x' } })).reason).toBe('request_invalid');
  });

  it('injection-shaped argument values stay literal', () => {
    const t = auth.narrow(root(), { argConstraints: [{ arg: 'to', oneOf: ['ok'] }] });
    expect(auth.authorize(t, req({ argValues: { to: 'x"); allow if true; check if ("' } })).verdict).toBe('DENY');
  });

  it('window allows inside and denies outside', () => {
    const t = auth.narrow(root({ expiresAt: new Date(NOW.getTime() + 48 * HOUR) }), { window: { startMinute: 9 * 60, endMinute: 17 * 60 } });
    expect(auth.authorize(t, req({ now: at(9) })).verdict).toBe('ALLOW');
    expect(auth.authorize(t, req({ now: at(16, 59) })).verdict).toBe('ALLOW');
    expect(auth.authorize(t, req({ now: at(17) })).verdict).toBe('DENY');
    expect(auth.authorize(t, req({ now: at(8, 59) })).verdict).toBe('DENY');
  });

  it('window spanning midnight', () => {
    const t = auth.narrow(root({ expiresAt: new Date(NOW.getTime() + 48 * HOUR) }), { window: { startMinute: 22 * 60, endMinute: 6 * 60 } });
    expect(auth.authorize(t, req({ now: at(23) })).verdict).toBe('ALLOW');
    expect(auth.authorize(t, req({ now: at(0, 0) })).verdict).toBe('ALLOW');
    expect(auth.authorize(t, req({ now: at(5, 59) })).verdict).toBe('ALLOW');
    expect(auth.authorize(t, req({ now: at(6) })).verdict).toBe('DENY');
    expect(auth.authorize(t, req({ now: at(12) })).verdict).toBe('DENY');
  });

  it('budget is inert for authorize and survives serialization', () => {
    const t = auth.narrow(root(), { maxCalls: 2 });
    expect(auth.authorize(t, req()).verdict).toBe('ALLOW');
    expect(auth.authorize(t, req()).verdict).toBe('ALLOW');
    expect(auth.authorize(auth.parse(auth.serialize(t), keys.pub as never), req()).verdict).toBe('ALLOW');
  });

  it('revocationId is hex and differs between a token and its narrowings', () => {
    const r = root();
    const n1 = auth.narrow(r, { maxCalls: 1 });
    const n2 = auth.narrow(r, { maxCalls: 2 });
    for (const t of [r, n1, n2]) expect(t.revocationId).toMatch(/^[0-9a-f]+$/);
    expect(new Set([r.revocationId, n1.revocationId, n2.revocationId]).size).toBe(3);
    expect(auth.parse(auth.serialize(n1), keys.pub as never).revocationId).toBe(n1.revocationId);
  });
});

describe('per-block revocation ids and budgets', () => {
  it('revocation ids are 128 hex characters, one per block, authority block first', () => {
    const r = root();
    const n1 = auth.narrow(r, { maxCalls: 5 });
    const n2 = auth.narrow(n1, { resourcePrefixes: ['/case/42/a/'] });
    expect(r.revocationIds).toHaveLength(1);
    expect(n2.revocationIds).toHaveLength(3);
    for (const id of n2.revocationIds) expect(id).toMatch(/^[0-9a-f]{128}$/);
    expect(n2.revocationIds.slice(0, 2)).toEqual(n1.revocationIds);
    expect(n2.revocationId).toBe(n2.revocationIds[2]);
  });
  it('blockBudgets reports each declared budget against its own block id', () => {
    const r = root();
    const n1 = auth.narrow(r, { maxCalls: 5 });
    const n2 = auth.narrow(n1, { resourcePrefixes: ['/case/42/a/'] });
    const n3 = auth.narrow(n2, { once: true });
    const budgets = auth.blockBudgets(n3);
    expect(budgets.map((b) => b.maxCalls)).toEqual([undefined, 5, undefined, 1]);
    expect(budgets.map((b) => b.revocationId)).toEqual(n3.revocationIds);
  });
  it('a block that mentions max_calls in an unreadable form is refused', () => {
    const blk = new auth.biscuit.BlockBuilder();
    blk.addCode('check if max_calls(5);');
    const tok = root();
    const forged = { ...tok, ...rewrap(tok.raw.appendBlock(blk)) };
    expect(() => auth.blockBudgets(forged)).toThrow(InvitationError);
  });
  it('a token whose ids do not line up with its blocks is refused', () => {
    const tok = root();
    expect(() => auth.blockBudgets({ ...tok, revocationIds: [] })).toThrow(InvitationError);
  });
});

function rewrap(raw: Invitation['raw']): Invitation {
  const ids = raw.getRevocationIdentifiers().map(String);
  return { raw, blocks: raw.countBlocks() - 1, revocationId: ids[ids.length - 1] ?? '', revocationIds: ids };
}
