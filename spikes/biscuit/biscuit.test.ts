import { describe, expect, it } from 'vitest';
import { authorizeRead, createSpikeTokens, withForgedRight } from './scenario.ts';

const { rootToken, attenuatedToken } = createSpikeTokens();

describe('biscuit spike scenario', () => {
  it('allows the attenuated token on /case/42/notes.md', () => {
    expect(authorizeRead(attenuatedToken, '/case/42/notes.md').verdict).toBe('ALLOW');
  });

  it('denies the attenuated token on /hr/salaries.csv with a logic reason', () => {
    const outcome = authorizeRead(attenuatedToken, '/hr/salaries.csv');
    expect(outcome.verdict).toBe('DENY');
    expect(outcome).toMatchObject({ verdict: 'DENY', reason: 'logic' });
  });

  it('denies a token with a forged right on /hr/salaries.csv with a logic reason', () => {
    const forged = withForgedRight(rootToken, '/');
    expect(authorizeRead(forged, '/hr/salaries.csv')).toMatchObject({
      verdict: 'DENY',
      reason: 'logic',
    });
  });
});
