import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { writeApprovalSettings } from '../../src/approval/file-rules-source.js';
import { parseApprovalSettings, printApprovalSettings } from '../../src/approval/rules.js';
import { APPROVAL_LIMITS } from '../../src/approval/types.js';
import type { ApprovalRule, ApprovalSettings, ApprovalSettingsError } from '../../src/approval/types.js';

const CODES: readonly ApprovalSettingsError[] = [
  'settings_invalid',
  'unknown_key',
  'nul_character',
  'tool_pattern_invalid',
  'resource_prefix_invalid',
  'too_many_rules',
  'number_out_of_bounds',
];

const alias = fc.stringMatching(/^[A-Za-z0-9_-]{1,64}$/);
const toolName = fc.oneof(fc.constant('*'), fc.stringMatching(/^[A-Za-z0-9_.-]{1,100}$/));
const segment = fc.stringMatching(/^[A-Za-z0-9_-]{1,12}$/);
const prefix = fc.array(segment, { minLength: 0, maxLength: 4 }).map((s) => `/${s.map((x) => `${x}/`).join('')}`);

const rule: fc.Arbitrary<ApprovalRule> = fc
  .record(
    {
      tool: fc.tuple(alias, toolName).map(([a, t]) => `${a}/${t}`),
      resourcePrefix: prefix,
      preview: fc.boolean(),
    },
    { requiredKeys: ['tool'] },
  )
  .map((r) => r as ApprovalRule);

const int = (b: { min: number; max: number }) => fc.integer({ min: b.min, max: b.max });

const validSettings: fc.Arbitrary<ApprovalSettings> = fc.record({
  rules: fc.array(rule, { maxLength: APPROVAL_LIMITS.maxRules }),
  holdMs: int(APPROVAL_LIMITS.holdMs),
  graceMs: int(APPROVAL_LIMITS.graceMs),
  maxPending: int(APPROVAL_LIMITS.maxPending),
});

const isClosedReject = (r: ReturnType<typeof parseApprovalSettings>) => !r.ok && CODES.includes(r.error);

function expectReject(input: unknown, code: ApprovalSettingsError): void {
  const r = parseApprovalSettings(input);
  expect(r).toEqual({ ok: false, error: code });
}

// One defect applied to otherwise valid settings, with the code it must produce.
const defect: fc.Arbitrary<{ input: unknown; code: ApprovalSettingsError }> = validSettings.chain((s) => {
  const base = JSON.parse(printApprovalSettings(s)) as Record<string, unknown>;
  const withRule = (r: Record<string, unknown>) => ({ ...base, rules: [...s.rules.slice(0, 49), r] });
  const badTool = fc.oneof(
    fc.constantFrom('', 'nosep', '/x', 'a/', 'a/b/c', 'a b/c', 'a/b c', 'é/x', 'a/**'),
    fc.stringMatching(/^[A-Za-z0-9_-]{65,70}\/x$/),
    fc.stringMatching(/^a\/[A-Za-z0-9_.-]{101,110}$/),
  );
  const badPrefix = fc.constantFrom('', 'case/', '/a/../b/', '/a/%2F/b/', '/a/%5C/', '/a/%252F/', '/a//b/', 'x', '\\a\\');
  const outside = (b: { min: number; max: number }) =>
    fc.oneof(
      fc.constant(b.min - 1),
      fc.constant(b.max + 1),
      fc.constant(1.5),
      fc.constant('5000'),
      fc.constant(null),
      fc.constant(Number.NaN),
    );
  const field = fc.constantFrom('holdMs', 'graceMs', 'maxPending' as const);
  return fc.oneof(
    fc.stringMatching(/^[a-z]{1,8}$/).filter((k) => !['rules'].includes(k) && !(k in base) && k !== 'holdMs')
      .map((k) => ({ input: { ...base, [`x_${k}`]: 1 }, code: 'unknown_key' as const })),
    fc.stringMatching(/^[a-z]{1,8}$/).map((k) => ({ input: withRule({ tool: 'a/b', [`x_${k}`]: 1 }), code: 'unknown_key' as const })),
    badTool.map((t) => ({ input: withRule({ tool: t }), code: 'tool_pattern_invalid' as const })),
    fc.constantFrom(1, null, undefined, ['a/b']).map((t) => ({ input: withRule({ tool: t }), code: 'tool_pattern_invalid' as const })),
    badPrefix.map((p) => ({ input: withRule({ tool: 'a/b', resourcePrefix: p }), code: 'resource_prefix_invalid' as const })),
    fc.constantFrom(1, null, true).map((p) => ({ input: withRule({ tool: 'a/b', resourcePrefix: p }), code: 'resource_prefix_invalid' as const })),
    fc.constantFrom('yes', 1, null).map((p) => ({ input: withRule({ tool: 'a/b', preview: p }), code: 'settings_invalid' as const })),
    fc.constantFrom('a/b\u0000', 'a/\u0000').map((t) => ({ input: withRule({ tool: t }), code: 'nul_character' as const })),
    fc.constantFrom('/a/\u0000/', '\u0000').map((p) => ({ input: withRule({ tool: 'a/b', resourcePrefix: p }), code: 'nul_character' as const })),
    fc.integer({ min: 1, max: 20 }).map((extra) => ({
      input: { ...base, rules: Array.from({ length: APPROVAL_LIMITS.maxRules + extra }, () => ({ tool: 'a/b' })) },
      code: 'too_many_rules' as const,
    })),
    fc.tuple(field, fc.constantFrom(0, 1, 2, 3)).chain(([f, i]) => {
      const b = APPROVAL_LIMITS[f];
      return outside(b).map((v) => ({ input: { ...base, [f]: v }, code: 'number_out_of_bounds' as const, i }));
    }),
    fc.constantFrom(null, 1, true, [], ['rules'], 'not json', '[]', '"x"', '1', 'null').map((v) => ({
      input: v,
      code: 'settings_invalid' as const,
    })),
    fc.constantFrom({ ...base, rules: {} }, { ...base, rules: 'a/b' }, { ...base, rules: [null] }, { ...base, rules: [[]] }).map((v) => ({
      input: v,
      code: 'settings_invalid' as const,
    })),
  );
});

// Feature: human-approval, Property 6: Approval settings round trip
describe('Property 6: Approval settings round trip', () => {
  it('Property 6: parse(print(s)) equals s for valid settings', () => {
    fc.assert(
      fc.property(validSettings, (s) => {
        const r = parseApprovalSettings(printApprovalSettings(s));
        expect(r).toEqual({ ok: true, settings: s });
        // Parsing the object form agrees with parsing the text form.
        expect(parseApprovalSettings(JSON.parse(printApprovalSettings(s)))).toEqual(r);
      }),
    );
  });

  it('Property 6: omitted number fields take their defaults', () => {
    fc.assert(
      fc.property(fc.array(rule, { maxLength: 5 }), (rules) => {
        const r = parseApprovalSettings({ rules });
        expect(r).toEqual({
          ok: true,
          settings: {
            rules,
            holdMs: APPROVAL_LIMITS.holdMs.default,
            graceMs: APPROVAL_LIMITS.graceMs.default,
            maxPending: APPROVAL_LIMITS.maxPending.default,
          },
        });
      }),
    );
  });

  it('Property 6: writing settings into a config file leaves other keys unchanged', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'uninvited-p6-'));
    try {
      await fc.assert(
        fc.asyncProperty(
          validSettings,
          fc.dictionary(
            fc.stringMatching(/^[a-z][A-Za-z0-9_]{0,10}$/).filter((k) => k !== 'approvals'),
            fc.jsonValue().map((v) => JSON.parse(JSON.stringify(v ?? null)) as unknown),
            { maxKeys: 6 },
          ),
          fc.boolean(),
          async (s, others, hadOld) => {
            const file = path.join(dir, 'uninvited.config.json');
            const before: Record<string, unknown> = hadOld ? { ...others, approvals: { rules: [] } } : { ...others };
            await writeFile(file, JSON.stringify(before), 'utf8');
            const out = await writeApprovalSettings(file, s);
            expect(out).toEqual(s);
            const after = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
            const { approvals, ...rest } = after;
            expect(rest).toEqual(others);
            expect(parseApprovalSettings(approvals)).toEqual({ ok: true, settings: s });
          },
        ),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('Property 6: settings with one defect reject with the expected closed code and never throw', () => {
    fc.assert(
      fc.property(defect, ({ input, code }) => {
        expectReject(input, code);
      }),
    );
  }, 60_000);

  it('Property 6: arbitrary input never throws and rejects only with a closed code', () => {
    fc.assert(
      fc.property(fc.oneof(fc.anything(), fc.jsonValue(), fc.string(), fc.json()), (input) => {
        const r = parseApprovalSettings(input);
        expect(r.ok || isClosedReject(r)).toBe(true);
      }),
    );
  });
});
