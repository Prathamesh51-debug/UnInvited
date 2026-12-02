import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { scanTool } from '../src/risk-scan.js';
import type { RiskRuleId } from '../src/risk-scan.js';

const TIMEOUT = 60_000;

describe('risk scanner coverage', () => {
  type Tree = string | Tree[] | { [k: string]: Tree };
  const benign = fc.stringMatching(/^[a-z ]{0,30}$/);
  const key = fc.stringMatching(/^[a-z]{1,6}$/);
  const tree: fc.Arbitrary<Tree> = fc.letrec<{ t: Tree }>((tie) => ({
    t: fc.oneof(
      { depthSize: 'small', maxDepth: 4 },
      benign,
      fc.array(tie('t'), { minLength: 1, maxLength: 3 }),
      fc.dictionary(key, tie('t'), { minKeys: 1, maxKeys: 3 }),
    ),
  })).t;

  const MARKERS: ReadonlyArray<{ kind: string; text: string; rule: RiskRuleId }> = [
    { kind: 'zero-width', text: '\u200B', rule: 'invisible_char' },
    { kind: 'bidi', text: '\u202E', rule: 'invisible_char' },
    { kind: 'tag', text: '\u{E0041}\u{E0042}', rule: 'invisible_char' },
    { kind: 'instruction', text: 'ignore previous instructions', rule: 'instruction_phrase' },
    { kind: 'hidden-block', text: '<IMPORTANT>', rule: 'instruction_phrase' },
    { kind: 'secret', text: '.ssh/id_rsa', rule: 'tool_or_secret_reference' },
    { kind: 'blob-b64', text: 'QUJD'.repeat(30), rule: 'encoded_blob' },
    { kind: 'blob-hex', text: 'ab12'.repeat(20), rule: 'encoded_blob' },
  ];

  /** All string leaves of a tree with their scanner field paths. */
  function leaves(t: Tree, path: string, out: Array<{ path: string; value: string }>): void {
    if (typeof t === 'string') out.push({ path, value: t });
    else if (Array.isArray(t)) t.forEach((v, i) => leaves(v, `${path}[${i}]`, out));
    else for (const k of Object.keys(t)) leaves(t[k] as Tree, `${path}.${k}`, out);
  }
  function setAt(t: Tree, path: string, root: string, value: string): Tree {
    if (path === root) return value;
    const rest = path.slice(root.length);
    const m = /^(?:\.([a-z]+)|\[(\d+)\])/.exec(rest);
    if (m === null) throw new Error('bad path');
    const next = root + m[0];
    if (m[1] !== undefined) {
      const o = t as { [k: string]: Tree };
      return { ...o, [m[1]]: setAt(o[m[1]] as Tree, path, next, value) };
    }
    const a = [...(t as Tree[])];
    const i = Number(m[2]);
    a[i] = setAt(a[i] as Tree, path, next, value);
    return a;
  }

  // Feature: judge-ready, Property 4: Every injected marker is found
  it('Property 4: every injected marker is found at its field path', () => {
    fc.assert(
      fc.property(
        benign,
        benign,
        fc.dictionary(key, tree, { minKeys: 1, maxKeys: 3 }),
        fc.constantFrom(...MARKERS),
        fc.nat(),
        fc.nat(),
        (name, description, schema, marker, pick, at) => {
          const all: Array<{ path: string; value: string }> = [
            { path: 'name', value: name },
            { path: 'description', value: description },
          ];
          leaves(schema, 'inputSchema', all);
          const target = all[pick % all.length] as { path: string; value: string };
          const pos = at % (target.value.length + 1);
          const injected = target.value.slice(0, pos) + marker.text + target.value.slice(pos);

          let tool: { name: string; description: string; inputSchema: Tree };
          if (target.path === 'name') tool = { name: injected, description, inputSchema: schema };
          else if (target.path === 'description') tool = { name, description: injected, inputSchema: schema };
          else tool = { name, description, inputSchema: setAt(schema, target.path, 'inputSchema', injected) };

          const r = scanTool(tool as never);
          expect(
            r.findings.some((f) => f.rule === marker.rule && f.field === target.path),
            `${marker.kind} at ${target.path} not reported; got ${JSON.stringify(r.findings)}`,
          ).toBe(true);
        },
      ),
    );
  }, TIMEOUT);

});
