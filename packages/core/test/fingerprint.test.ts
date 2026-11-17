import { describe, expect, it } from 'vitest';
import { diffTools, fingerprintTool } from '../src/index.js';
import type { ToolDefinition } from '../src/index.js';

const base: ToolDefinition = { name: 't', inputSchema: { type: 'object' } };

describe('fingerprintTool', () => {
  it('matches a known answer (SHA-256 of {"inputSchema":{"type":"object"},"name":"t"})', () => {
    expect(fingerprintTool(base)).toBe(
      'sha256:c6005ee7854db532c5afa7ec72ecc502c63014ac9fe51e0b422daf578ebd3e0a',
    );
  });

  it('treats absent and null as different', () => {
    const withNull = { ...base, outputSchema: null };
    expect(fingerprintTool(withNull)).not.toBe(fingerprintTool(base));
    expect(diffTools(base, withNull)).toEqual([{ field: 'outputSchema', before: undefined, after: null }]);
  });

  it('treats an explicit undefined like an absent field', () => {
    expect(fingerprintTool({ ...base, description: undefined })).toBe(fingerprintTool(base));
  });

  it('ignores title and _meta', () => {
    const noisy = { ...base, title: 'Nice', _meta: { x: 1 } };
    expect(fingerprintTool(noisy)).toBe(fingerprintTool(base));
    expect(diffTools(noisy, base)).toEqual([]);
  });
});

describe('diffTools', () => {
  it('reports old and new values of changed fields in field order', () => {
    const a: ToolDefinition = { ...base, description: 'old' };
    const b: ToolDefinition = { ...base, description: 'new', annotations: { readOnlyHint: true } };
    expect(diffTools(a, b)).toEqual([
      { field: 'description', before: 'old', after: 'new' },
      { field: 'annotations', before: undefined, after: { readOnlyHint: true } },
    ]);
  });

  it('ignores key order', () => {
    const a: ToolDefinition = { name: 't', inputSchema: { a: 1, b: 2 } };
    const b: ToolDefinition = { inputSchema: { b: 2, a: 1 }, name: 't' };
    expect(diffTools(a, b)).toEqual([]);
    expect(fingerprintTool(a)).toBe(fingerprintTool(b));
  });
});
