// Example tests for combineVerdicts: project-foundation Requirements 5.3, 5.4, 5.5.
import { describe, expect, it } from 'vitest';
import { combineVerdicts } from '../src/index.js';

describe('combineVerdicts', () => {
  it('gives DENY for an empty list (default deny)', () => {
    expect(combineVerdicts([])).toBe('DENY');
  });

  it('gives ALLOW when every verdict is ALLOW', () => {
    expect(combineVerdicts(['ALLOW', 'ALLOW'])).toBe('ALLOW');
  });

  it('gives DENY when any verdict is DENY (deny overrides)', () => {
    expect(combineVerdicts(['ALLOW', 'DENY'])).toBe('DENY');
  });
});
