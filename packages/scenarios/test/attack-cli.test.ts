import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatAttackResultsDoc, main } from '../src/attack/cli.js';
import { ATTACK_CASES } from '../src/attack/registry.js';
import { runAttackSuite } from '../src/attack/runner.js';
import type { AttackCase } from '../src/attack/types.js';

function fake(
  id: string,
  expectation: AttackCase['expectation'],
  actual: 'blocked' | 'allowed',
  category: AttackCase['category'] = 'identity',
): AttackCase {
  return {
    id,
    category,
    title: id,
    source: 'test',
    expectation,
    run: async () => ({ actual, check: actual === 'blocked' ? 'identity' : 'none' }),
  };
}

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { stdout: (l: string) => out.push(l), stderr: (l: string) => err.push(l) } };
}

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'uninvited-attack-cli-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('attack CLI exit codes', () => {
  it('exits 0 when every injected case matches', async () => {
    const t = io();
    const code = await main([], t.io, {
      cases: [fake('a', 'blocked', 'blocked'), fake('b', 'expected-miss', 'allowed')],
      outFile: path.join(root, 'out.md'),
      summaryFile: undefined,
    });
    expect(code).toBe(0);
    expect(t.out.at(-1)).toBe('2/2 matched');
  });

  it('exits 1 when an injected case mismatches', async () => {
    const t = io();
    const code = await main([], t.io, {
      cases: [fake('a', 'blocked', 'blocked'), fake('bad', 'blocked', 'allowed')],
      outFile: path.join(root, 'out.md'),
      summaryFile: undefined,
    });
    expect(code).toBe(1);
    expect(t.out.at(-1)).toBe('1/2 matched');
  });

  it('exits 1 when the case list has a duplicate id', async () => {
    const t = io();
    const code = await main([], t.io, {
      cases: [fake('a', 'blocked', 'blocked'), fake('a', 'blocked', 'blocked')],
      outFile: path.join(root, 'out.md'),
      summaryFile: undefined,
    });
    expect(code).toBe(1);
    expect(t.err[0]).toContain('attack suite failed');
  });

  it('exits 2 on any argument and writes nothing', async () => {
    const t = io();
    const out = path.join(root, 'out.md');
    expect(await main(['extra'], t.io, { cases: [], outFile: out, summaryFile: undefined })).toBe(2);
    expect(t.err[0]).toContain('usage: pnpm attack-suite');
    expect(t.out).toEqual([]);
    await expect(readFile(out, 'utf8')).rejects.toThrow();
  });
});

describe('attack results document', () => {
  it('has counts per result and per category, escaped rows, and the expected-miss section', async () => {
    const cases = [
      fake('a', 'blocked', 'blocked', 'identity'),
      fake('b', 'blocked', 'blocked', 'identity'),
      fake('bad', 'blocked', 'allowed', 'ssrf'),
      fake('pipe|id', 'allowed', 'allowed', 'ssrf'),
      { ...fake('boom', 'blocked', 'blocked', 'budget'), run: async () => Promise.reject(new Error('x')) },
      fake('miss-1', 'expected-miss', 'allowed', 'expected-miss'),
    ];
    const doc = formatAttackResultsDoc(await runAttackSuite(cases));
    expect(doc).toContain('- Total cases: 6');
    expect(doc).toContain('- Match: 4');
    expect(doc).toContain('- Mismatch: 1');
    expect(doc).toContain('- Error: 1');
    expect(doc).toContain('| identity | 2 | 2 |');
    expect(doc).toContain('| ssrf | 2 | 1 |');
    expect(doc).toContain('| budget | 1 | 0 |');
    expect(doc).toContain('| pipe\\|id | ssrf | allowed | allowed | none | match |');
    expect(doc).toContain('| bad | ssrf | blocked | allowed | none | MISMATCH |');
    expect(doc).toContain('| boom | budget | blocked | error | none | MISMATCH |');
    expect(doc).toContain('## Expected misses');
    expect(doc).toContain('Rows: `pipe|id`, `miss-1`.');
  });

  it('keeps a case id with newlines and control characters on one table row', async () => {
    const doc = formatAttackResultsDoc(await runAttackSuite([fake('a\r\nb\tc\u0000d|e', 'blocked', 'blocked')]));
    expect(doc).toContain('| a  b c d\\|e | identity | blocked | blocked | identity | match |');
    expect(doc).not.toMatch(/\r|\u0000/);
  });

  it('says so when there are no expected-miss rows', async () => {
    const doc = formatAttackResultsDoc(await runAttackSuite([fake('a', 'blocked', 'blocked')]));
    expect(doc).toContain('## Expected misses');
    expect(doc).toContain('No such rows in this run.');
  });

  it('is written to the out file and equals the formatted report', async () => {
    const out = path.join(root, 'nested', 'out.md');
    const cases = [fake('a', 'blocked', 'blocked')];
    await main([], io().io, { cases, outFile: out, summaryFile: undefined });
    expect(await readFile(out, 'utf8')).toBe(formatAttackResultsDoc(await runAttackSuite(cases)));
  });
});

describe('GITHUB_STEP_SUMMARY', () => {
  it('appends the document to the summary file when set, keeping earlier content', async () => {
    const summary = path.join(root, 'summary.md');
    await writeFile(summary, 'earlier\n', 'utf8');
    const cases = [fake('a', 'blocked', 'blocked')];
    await main([], io().io, { cases, outFile: path.join(root, 'out.md'), summaryFile: summary });
    const text = await readFile(summary, 'utf8');
    expect(text.startsWith('earlier\n# Attack suite results')).toBe(true);
    expect(text).toContain('| a | identity | blocked | blocked | identity | match |');
  });

  it('leaves no summary file when it is unset or empty', async () => {
    const summary = path.join(root, 'summary.md');
    for (const s of [undefined, '']) {
      await main([], io().io, { cases: [fake('a', 'blocked', 'blocked')], outFile: path.join(root, 'o.md'), summaryFile: s });
    }
    await expect(readFile(summary, 'utf8')).rejects.toThrow();
  });
});

describe('committed docs/attack-results.md', () => {
  it('matches what the CLI generates now', async () => {
    const committed = fileURLToPath(new URL('../../../docs/attack-results.md', import.meta.url));
    const out = path.join(root, 'fresh.md');
    const t = io();
    const code = await main([], t.io, { cases: ATTACK_CASES, outFile: out, summaryFile: undefined });
    expect(code).toBe(0);
    const fresh = await readFile(out, 'utf8');
    const stored = (await readFile(committed, 'utf8')).replace(/\r\n/g, '\n');
    expect(stored, 'docs/attack-results.md is stale: run `pnpm attack-suite`').toBe(fresh);
  }, 120_000);
});
