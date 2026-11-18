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
