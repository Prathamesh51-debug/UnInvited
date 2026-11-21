import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Vitest runs with the package directory as cwd (import.meta.url is not a file URL under happy-dom).
const root = process.cwd();
const stylesCss = readFileSync(resolve(root, 'src', 'styles.css'), 'utf8');
const indexHtml = readFileSync(resolve(root, 'index.html'), 'utf8');

interface Rule {
  selector: string;
  /** Declarations with whitespace collapsed. */
  body: string;
  /** Preludes of the enclosing at-rules, outermost first. */
  at: string[];
}

/** A small brace-matching CSS reader: every style rule with its selector, body, and enclosing at-rules. */
function parseCss(css: string): Rule[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: Rule[] = [];
  const stack: { prelude: string; start: number }[] = [];
  let mark = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') {
      stack.push({ prelude: src.slice(mark, i).replace(/\s+/g, ' ').trim(), start: i + 1 });
      mark = i + 1;
    } else if (ch === '}') {
      const top = stack.pop();
      if (top === undefined) throw new Error(`unbalanced brace at ${i}`);
      if (!top.prelude.startsWith('@')) {
        rules.push({
          selector: top.prelude,
          body: src.slice(top.start, i).replace(/\s+/g, ' ').trim(),
          at: stack.map((s) => s.prelude),
        });
      }
      mark = i + 1;
    }
  }
  expect(stack, 'unclosed block').toHaveLength(0);
  return rules;
}

const rules = parseCss(stylesCss);
const inMedia = (r: Rule, query: RegExp) => r.at.some((a) => a.startsWith('@media') && query.test(a));
const selectors = (r: Rule) => r.selector.split(',').map((s) => s.trim());

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return tsxFiles(p);
    return e.name.endsWith('.tsx') ? [p] : [];
  });
}

const HEX = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/i;
const FUNC_COLOR = /\b(?:rgba?|hsla?)\(/i;

describe('styles.css', () => {
  it('has no colour literal; components have none either', () => {
    expect(stylesCss).not.toMatch(HEX);
    expect(stylesCss).not.toMatch(FUNC_COLOR);
    const files = tsxFiles(resolve(root, 'src'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      expect(text, f).not.toMatch(HEX);
      expect(text, f).not.toMatch(FUNC_COLOR);
    }
  });

  it('has no url(), @import, or @font-face', () => {
    expect(stylesCss).not.toMatch(/url\(|@import|@font-face/i);
  });

  it('removes every animation and transition under prefers-reduced-motion: reduce', () => {
    const reduce = rules.filter((r) => inMedia(r, /prefers-reduced-motion:\s*reduce/));
    const all = reduce.find((r) => selectors(r).includes('*'));
    expect(all?.body).toMatch(/animation:\s*none/);
    expect(all?.body).toMatch(/transition:\s*none/);
  });

  it('runs animations and transitions only under prefers-reduced-motion: no-preference', () => {
    const moving = rules.filter((r) => /(?:^|;\s*)(?:animation|transition)\s*:(?!\s*none)/.test(r.body));
    expect(moving.length).toBeGreaterThan(0);
    for (const r of moving) expect(inMedia(r, /prefers-reduced-motion:\s*no-preference/), r.selector).toBe(true);
  });

  it('draws a 3 px focus outline at a 4 px offset on every :focus-visible element', () => {
    const focus = rules.find((r) => r.at.length === 0 && r.selector === ':focus-visible');
    expect(focus?.body).toMatch(/outline:\s*3px solid var\(--color-focus\)/);
    expect(focus?.body).toMatch(/outline-offset:\s*4px/);
  });

  it('lets the graph scroll sideways with a 560 px minimum width', () => {
    expect(rules.find((r) => r.selector === '.graph-scroll' && r.at.length === 0)?.body).toMatch(/overflow-x:\s*auto/);
    expect(rules.find((r) => r.selector === '.gsvg')?.body).toMatch(/min-width:\s*560px/);
  });

  it('uses a 12-column board grid from 1000px and v02 narrow frame at 640px and below', () => {
    const wide = rules.filter((r) => inMedia(r, /min-width:\s*1000px/));
    expect(wide.find((r) => r.selector === '.board')?.body).toMatch(
      /grid-template-columns:\s*repeat\(12,\s*minmax\(0,\s*1fr\)\)/,
    );
    const narrow = rules.filter((r) => inMedia(r, /max-width:\s*640px/));
    expect(narrow.map((r) => r.selector)).toEqual(expect.arrayContaining(['.page', '.card', '.btns button']));
    // One column below 1000px: thread stubs shown, board threads and note hidden.
    expect(rules.find((r) => r.selector === '.board' && r.at.length === 0)?.body).toMatch(
      /grid-template-columns:\s*minmax\(0,\s*1fr\)/,
    );
    expect(rules.find((r) => r.selector === '.up' && inMedia(r, /max-width:\s*999px/))?.body).toMatch(/display:\s*block/);
    expect(rules.find((r) => r.selector === '.threads' && r.at.length === 0)?.body).toMatch(/display:\s*none/);
    expect(rules.find((r) => r.selector === '.note' && r.at.length === 0)?.body).toMatch(/display:\s*none/);
  });

  it.each(['.card::before', '.card::after', '.btns button:nth-child', '.inspector-block:nth-child', '.thread', '.bar', '.note'])(
    'has a rule for the port-map selector %s',
    (sel) => {
      expect(rules.some((r) => selectors(r).some((s) => s.includes(sel)))).toBe(true);
    },
  );

  it('fixes no width above 375 px outside the graph scroll region', () => {
    for (const r of rules) {
      for (const m of r.body.matchAll(/(?:^|;\s*)((?:min-)?width)\s*:\s*(\d+(?:\.\d+)?)px/g)) {
        if (Number(m[2]) <= 375) continue;
        expect(selectors(r).every((s) => s.startsWith('.gsvg')), `${r.selector} { ${m[1]}: ${m[2]}px }`).toBe(true);
      }
    }
  });
});

describe('index.html', () => {
  it('has the viewport meta tag', () => {
    expect(indexHtml).toMatch(/<meta name="viewport" content="width=device-width, initial-scale=1(?:\.0)?"/);
  });
});
