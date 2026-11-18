import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { fingerprintTool } from '@uninvited/core';
import type { Json, ToolDefinition } from '@uninvited/core';
import { parseLock, serializeLock } from '../src/lockfile.js';
import type { LockFile, ToolPin } from '../src/lockfile.js';

// JSON text cannot carry -0, so normalize through a JSON round trip.
const jsonArb = fc.jsonValue({ maxDepth: 2 }).map((v) => JSON.parse(JSON.stringify(v)) as Json);
const name = fc.stringMatching(/^[a-z][a-z0-9_]{0,8}$/);
const hash = fc.stringMatching(/^[0-9a-f]{64}$/).map((h) => `sha256:${h}` as const);

const defArb: fc.Arbitrary<ToolDefinition> = fc
  .record({ name, description: fc.option(fc.string(), { nil: undefined }), inputSchema: jsonArb, annotations: fc.option(jsonArb, { nil: undefined }) })
  .map((r) => {
    const d: ToolDefinition = { name: r.name, inputSchema: r.inputSchema };
    if (r.description !== undefined) d.description = r.description;
    if (r.annotations !== undefined) d.annotations = r.annotations;
    return d;
  });

const toolPinArb: fc.Arbitrary<ToolPin> = fc.oneof(
  hash.map((seen): ToolPin => ({ state: 'pending', seen })),
  defArb.map((definition): ToolPin => ({ state: 'approved', fingerprint: fingerprintTool(definition), definition, approvedAt: '2026-11-20T10:00:00.000Z' })),
  fc.tuple(defArb, hash).map(([definition, seen]): ToolPin => ({ state: 'quarantined', fingerprint: fingerprintTool(definition), definition, seen })),
);

const identityArb = fc.oneof(
  fc.constant({ state: 'pending' as const }),
  hash.map((id) => ({ state: 'approved' as const, id })),
  fc.tuple(hash, hash).map(([id, seen]) => ({ state: 'quarantined' as const, id, seen })),
);

const lockArb: fc.Arbitrary<LockFile> = fc
  .dictionary(name, fc.record({ identity: identityArb, tools: fc.dictionary(name, toolPinArb) }))
  .map((servers) => ({ version: 1 as const, servers }));

/** Rebuild with keys in a shuffled order (seeded). */
function shuffle(v: unknown, seed: number): unknown {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => shuffle(x, seed));
  const keys = Object.keys(v);
  const ordered = keys
    .map((k, i) => ({ k, s: Math.imul(seed ^ (i + 1), 2654435761) ^ k.length }))
    .sort((a, b) => a.s - b.s)
    .map((x) => x.k);
  const out: Record<string, unknown> = {};
  for (const k of ordered) Object.defineProperty(out, k, { value: shuffle((v as Record<string, unknown>)[k], seed + 1), enumerable: true, writable: true, configurable: true });
  return out;
}

describe('lockfile properties', () => {
  // Feature: gateway-pinning, Property 2: Lockfile round trip and stable text
  it('Property 2: round trip and stable text whatever the key order', () => {
    fc.assert(
      fc.property(lockArb, fc.integer(), (lock, seed) => {
        const built = shuffle(lock, seed) as LockFile;
        const text = serializeLock(built);
        const parsed = parseLock(text);
        expect(parsed).toEqual(lock);
        expect(serializeLock(parsed)).toBe(text);
        expect(serializeLock(lock)).toBe(text);
      }),
    );
  });
});
