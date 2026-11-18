import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { fingerprintTool } from '@uninvited/core';
import type { Json, ToolDefinition } from '@uninvited/core';
import { evaluateTool } from '../src/pins.js';
import type { ToolPin } from '../src/lockfile.js';

const jsonArb = fc.jsonValue({ maxDepth: 2 }).map((v) => JSON.parse(JSON.stringify(v)) as Json);
const hash = fc.stringMatching(/^[0-9a-f]{64}$/).map((h) => `sha256:${h}` as const);
const defArb: fc.Arbitrary<ToolDefinition> = fc
  .record({
    name: fc.stringMatching(/^[a-z][a-z0-9_]{0,8}$/),
    description: fc.option(fc.string(), { nil: undefined }),
    inputSchema: jsonArb,
  })
  .map((r) => {
    const d: ToolDefinition = { name: r.name, inputSchema: r.inputSchema };
    if (r.description !== undefined) d.description = r.description;
    return d;
  });

type Case = { identityOk: boolean; pin: ToolPin | undefined; current: ToolDefinition; pinned: ToolDefinition | undefined };

const caseArb: fc.Arbitrary<Case> = fc
  .tuple(
    fc.boolean(),
    fc.constantFrom('none', 'pending', 'approved', 'quarantined'),
    defArb,
    defArb,
    fc.boolean(),
    hash,
  )
  .map(([identityOk, kind, current, other, same, seen]) => {
    const pinned = same ? current : other;
    const base = { fingerprint: fingerprintTool(pinned), definition: pinned };
    const pin: ToolPin | undefined =
      kind === 'none'
        ? undefined
        : kind === 'pending'
          ? { state: 'pending', seen }
          : kind === 'approved'
            ? { state: 'approved', ...base }
            : { state: 'quarantined', ...base, seen };
    return { identityOk, pin, current, pinned: pin?.definition };
  });

describe('gateway pins', () => {
  // Feature: gateway-pinning, Property 3: A tool is approved only when identity, pin, and fingerprint all match
  it('Property 3: a tool is approved only when identity, pin, and fingerprint all match', () => {
    fc.assert(
      fc.property(caseArb, ({ identityOk, pin, current }) => {
        const r = evaluateTool(identityOk, pin, current);
        const expected = identityOk && pin?.state === 'approved' && pin.fingerprint === fingerprintTool(current);
        expect(r.state === 'approved').toBe(expected);
        if (r.state !== 'approved') expect(r.reasons).not.toContain('ok');
      }),
    );
  });
});
