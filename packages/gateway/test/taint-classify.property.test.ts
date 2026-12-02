import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { classifyTool, createTaintTracker, isRiskyServer, type TaintConfig } from '../src/taint.js';
import { expandPresets, TAINT_PRESETS, type PresetName } from '../src/taint-presets.js';

const PRESET_KEYS = Object.keys(TAINT_PRESETS) as PresetName[];

const aliasArb = fc.constantFrom('github', 'slack', 'crypt', 'mail', 'sentry', 'supabase', 'other', 'tools');
const toolArb = fc.constantFrom('read_file', 'send_export', 'execute_sql', 'issue_write', 'search_code', 'foo', 'bar');
const patternArb = fc
  .tuple(aliasArb, fc.oneof(toolArb, fc.constant('*')))
  .map(([a, t]) => `${a}/${t}`);
const listArb = fc.array(patternArb, { maxLength: 6 });

const cfgArb: fc.Arbitrary<TaintConfig> = fc.record({
  mode: fc.constantFrom('approve', 'deny'),
  sources: listArb,
  sinks: listArb,
  allowAfterTaint: listArb,
  unlabeled: fc.constantFrom('ignore', 'sink'),
  presets: fc.uniqueArray(fc.constantFrom(...PRESET_KEYS), { maxLength: 6 }),
});

function hit(list: readonly string[], alias: string, tool: string): boolean {
  return list.includes(`${alias}/${tool}`) || list.includes(`${alias}/*`);
}

describe('taint classification', () => {
  // Feature: response-guards, Property 5: Sink classification
  it('Property 5: classifyTool marks labeled sinks, and unlabeled tools only when unlabeled is sink and the server is risky', () => {
    fc.assert(
      fc.property(cfgArb, aliasArb, toolArb, fc.boolean(), (cfg, alias, tool, risky) => {
        const role = classifyTool(cfg, alias, tool, risky);
        const preset = cfg.presets.includes(alias) ? expandPresets([alias]) : { sources: [], sinks: [] };
        const isSource = hit(cfg.sources, alias, tool) || hit(preset.sources, alias, tool);
        const labeledSink = hit(cfg.sinks, alias, tool) || hit(preset.sinks, alias, tool);

        expect(role.source).toBe(isSource);
        expect(role.exempt).toBe(hit(cfg.allowAfterTaint, alias, tool));
        if (labeledSink) expect(role.sink).toBe(true);
        else if (isSource) expect(role.sink).toBe(false);
        else expect(role.sink).toBe(cfg.unlabeled === 'sink' && risky);
      }),
    );
  });

  // Feature: response-guards, Property 5: Sink classification
  it('Property 5: a listed sink is a sink on any server kind, and unlabeled tools are never sinks with unlabeled=ignore', () => {
    fc.assert(
      fc.property(cfgArb, aliasArb, toolArb, fc.boolean(), (cfg, alias, tool, risky) => {
        const asSink: TaintConfig = { ...cfg, sinks: [...cfg.sinks, `${alias}/${tool}`] };
        expect(classifyTool(asSink, alias, tool, risky).sink).toBe(true);
        const ignoring: TaintConfig = { ...cfg, unlabeled: 'ignore', sinks: [], presets: [] };
        expect(classifyTool(ignoring, alias, tool, risky).sink).toBe(false);
      }),
    );
  });

  // Feature: response-guards, Property 5: Sink classification
  it('Property 5: expanded preset patterns always name the preset alias, and aliases filter presets', () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.constantFrom(...PRESET_KEYS, 'nope'), { maxLength: 7 }), fc.subarray(PRESET_KEYS), (names, present) => {
        const all = expandPresets(names);
        const known = names.filter((n) => (PRESET_KEYS as string[]).includes(n));
        for (const p of [...all.sources, ...all.sinks]) {
          expect(known.some((n) => p.startsWith(`${n}/`))).toBe(true);
        }
        for (const n of known) {
          const one = expandPresets([n]);
          for (const p of [...one.sources, ...one.sinks]) expect(p.startsWith(`${n}/`)).toBe(true);
        }
        const filtered = expandPresets(names, new Set(present));
        const expected = expandPresets(names.filter((n) => (present as string[]).includes(n)));
        expect(filtered).toEqual(expected);
      }),
    );
  });

  // Feature: response-guards, Property 5: Sink classification
  it('Property 5: isRiskyServer is true for http and for unpinned stdio without identityDir only', () => {
    fc.assert(
      fc.property(fc.boolean(), fc.option(fc.constant('/srv/dir'), { nil: undefined }), fc.boolean(), (http, dir, pinned) => {
        const server = http
          ? { alias: 'a', transport: 'http' as const, url: 'https://x.example/mcp' }
          : {
              alias: 'a',
              transport: 'stdio' as const,
              command: 'node',
              args: [] as string[],
              ...(dir === undefined ? {} : { identityDir: dir }),
            };
        expect(isRiskyServer(server, pinned)).toBe(http || (dir === undefined && !pinned));
      }),
    );
  });

  it('Property 5: the tracker starts clear, marks once, and cannot be cleared', () => {
    const t = createTaintTracker();
    expect(t.tainted).toBe(false);
    t.mark();
    t.mark();
    expect(t.tainted).toBe(true);
    expect('clear' in t).toBe(false);
  });
});
