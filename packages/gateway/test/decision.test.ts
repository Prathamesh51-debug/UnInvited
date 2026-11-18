import { describe, expect, it } from 'vitest';
import { decideCall } from '../src/decision.js';
import type { Check } from '../src/decision.js';

const ctx = { alias: 'a', tool: 't', args: {} };
const allow: Check = () => ({ verdict: 'ALLOW', reasons: ['ok'] });
const deny: Check = () => ({ verdict: 'DENY', reasons: ['tool_changed'], diff: [{ field: 'description', before: 'a', after: 'b' }] });

describe('decideCall', () => {
  it('identity only', async () => {
    expect((await decideCall(ctx, allow)).verdict).toBe('ALLOW');
    const d = await decideCall(ctx, deny);
    expect(d.verdict).toBe('DENY');
    expect(d.diff).toHaveLength(1);
  });
  it('a denying authority stub wins and reasons are merged', async () => {
    const authority: Check = async () => ({ verdict: 'DENY', reasons: ['method_denied'] });
    expect(await decideCall(ctx, allow, authority)).toEqual({ verdict: 'DENY', reasons: ['ok', 'method_denied'] });
  });
  it('a throwing check is DENY identity_error', async () => {
    const boom: Check = () => {
      throw new Error('secret detail');
    };
    expect(await decideCall(ctx, boom)).toEqual({ verdict: 'DENY', reasons: ['identity_error'] });
    expect((await decideCall(ctx, allow, boom)).verdict).toBe('DENY');
  });
  it('allowing identity and authority ALLOW', async () => {
    expect((await decideCall(ctx, allow, allow)).verdict).toBe('ALLOW');
  });
});
describe('authority detail', () => {
  it('a throwing authority check is DENY authority_error, identity stays identity_error', async () => {
    const boom: Check = () => {
      throw new Error('secret detail');
    };
    const d = await decideCall(ctx, allow, boom);
    expect(d.verdict).toBe('DENY');
    expect(d.reasons).toEqual(['ok', 'authority_error']);
    expect(d.authority).toEqual({ verdict: 'DENY', reason: 'authority_error' });
    expect((await decideCall(ctx, boom, allow)).reasons).toEqual(['identity_error', 'ok']);
  });
  it('copies the authority detail and requires both checks to ALLOW', async () => {
    const authority: Check = () => ({ verdict: 'ALLOW', reasons: ['ok'], authority: { verdict: 'ALLOW', reason: 'ok', blocks: 2 } });
    const ok = await decideCall({ ...ctx, fingerprint: 'sha256:x' }, allow, authority);
    expect(ok.verdict).toBe('ALLOW');
    expect(ok.authority).toEqual({ verdict: 'ALLOW', reason: 'ok', blocks: 2 });
    expect((await decideCall(ctx, deny, authority)).verdict).toBe('DENY');
    const denied: Check = () => ({ verdict: 'DENY', reasons: ['token_missing'], authority: { verdict: 'DENY', reason: 'token_missing' } });
    expect((await decideCall(ctx, allow, denied)).authority?.reason).toBe('token_missing');
  });
});
