import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FINGERPRINT_FIELDS, canonicalize, diffTools, fingerprintTool } from '../src/index.js';
import type { Json, ToolDefinition } from '../src/index.js';
import { reorder } from './reorder.js';

const jsonArb = fc.jsonValue({ maxDepth: 3 }) as fc.Arbitrary<Json>;
const optJson = fc.option(jsonArb, { nil: undefined });

const toolArb: fc.Arbitrary<ToolDefinition> = fc
  .record({ name: fc.string(), description: optJson, inputSchema: jsonArb, outputSchema: optJson, annotations: optJson })
  .map((r) => {
    const t: ToolDefinition = { name: r.name, inputSchema: r.inputSchema };
    if (r.description !== undefined) t.description = r.description as string;
    if (r.outputSchema !== undefined) t.outputSchema = r.outputSchema;
    if (r.annotations !== undefined) t.annotations = r.annotations;
    return t;
  });

const canon = (v: unknown): string | undefined => (v === undefined ? undefined : canonicalize(v as Json));

function reorderTool(t: ToolDefinition, seed: number): ToolDefinition {
  const r = reorder(t as unknown as Json, seed) as unknown as ToolDefinition;
  return r;
}

describe('fingerprint properties', () => {
  // Feature: tool-identity, Property 2: P2 fingerprint reflects exactly the security-relevant fields
  it('P2: key reordering does not change the fingerprint', () => {
    fc.assert(
      fc.property(toolArb, fc.integer(), (t, seed) => {
        expect(fingerprintTool(reorderTool(t, seed))).toBe(fingerprintTool(t));
      }),
    );
  });

  // Feature: tool-identity, Property 2: P2 fingerprint reflects exactly the security-relevant fields
  it('P2: changing, adding, or removing a relevant field changes the fingerprint', () => {
    fc.assert(
      fc.property(toolArb, fc.constantFrom(...FINGERPRINT_FIELDS), optJson, fc.string(), (t, field, nv, ns) => {
        const next: Record<string, unknown> = { ...t };
        const value: unknown = field === 'name' ? ns : field === 'description' ? (nv === undefined ? undefined : String(canon(nv))) : nv;
        if (value === undefined && (field === 'name' || field === 'inputSchema')) return;
        const v2 = field === 'inputSchema' && value === undefined ? undefined : value;
        next[field] = v2;
        fc.pre(canon(t[field]) !== canon(v2));
        expect(fingerprintTool(next as ToolDefinition)).not.toBe(fingerprintTool(t));
      }),
    );
  });

  // Feature: tool-identity, Property 2: P2 fingerprint reflects exactly the security-relevant fields
  it('P2: title and _meta do not affect the fingerprint', () => {
    fc.assert(
      fc.property(toolArb, fc.option(fc.string(), { nil: undefined }), optJson, (t, title, meta) => {
        expect(fingerprintTool({ ...t, title, _meta: meta })).toBe(fingerprintTool(t));
      }),
    );
  });

  // Feature: tool-identity, Property 2: P2 fingerprint reflects exactly the security-relevant fields
  it('P2: diff is empty iff fingerprints are equal, and lists exactly the differing fields', () => {
    fc.assert(
      fc.property(toolArb, toolArb, fc.integer(), fc.boolean(), (a, other, seed, same) => {
        const b = same ? reorderTool(a, seed) : other;
        const diff = diffTools(a, b);
        expect(diff.length === 0).toBe(fingerprintTool(a) === fingerprintTool(b));
        const differing = FINGERPRINT_FIELDS.filter((f) => canon(a[f]) !== canon(b[f]));
        expect(diff.map((d) => d.field)).toEqual(differing);
      }),
    );
  });
});
