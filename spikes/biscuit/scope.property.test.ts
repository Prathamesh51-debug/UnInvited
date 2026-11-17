import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { createSpikeTokens, authorizeRead } from './scenario.ts';

const { rootToken, attenuatedToken } = createSpikeTokens();

const safeSegment = fc.stringMatching(/^[A-Za-z0-9_-]{1,12}(\.[A-Za-z0-9]{1,4})?$/);
const safeRelativePath = fc.array(safeSegment, { minLength: 1, maxLength: 4 }).map((segments) => segments.join('/'));
const otherCaseId = fc.stringMatching(/^[0-9]{1,4}$/).filter((id) => id !== '42');

describe('Biscuit spike scope', () => {
  // Feature: project-foundation, Property 4: Attenuation narrows the spike invitation to /case/42/
  it('Property 4: attenuation narrows the spike invitation to /case/42/', () => {
    fc.assert(
      fc.property(safeRelativePath, otherCaseId, (r, c) => {
        expect(authorizeRead(attenuatedToken, `/case/42/${r}`).verdict).toBe('ALLOW');
        expect(authorizeRead(attenuatedToken, `/hr/${r}`)).toMatchObject({ verdict: 'DENY', reason: 'logic' });
        expect(authorizeRead(attenuatedToken, `/case/${c}/${r}`)).toMatchObject({ verdict: 'DENY', reason: 'logic' });

        expect(authorizeRead(rootToken, `/case/42/${r}`).verdict).toBe('ALLOW');
        expect(authorizeRead(rootToken, `/case/${c}/${r}`).verdict).toBe('ALLOW');
        expect(authorizeRead(rootToken, `/hr/${r}`)).toMatchObject({ verdict: 'DENY', reason: 'logic' });
      }),
    );
  });
});
