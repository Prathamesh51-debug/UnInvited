import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runDefinition, runScenario } from '../src/runner.js';
import type { RunOptions } from '../src/runner.js';
import type { BlockView, ScenarioDef, ScenarioTrace } from '../src/trace.js';

const NAMES = [
  'legit-delegation',
  'escalation-attempt',
  'changeling-swap',
  'stale-token-after-swap',
  'path-traversal',
] as const;
type Name = (typeof NAMES)[number];

const RUN_TAG = 'sess1234';
const NOW = new Date('2026-11-17T12:00:00.000Z');

let root: string;
let opts: RunOptions;
const traces = {} as Record<Name, ScenarioTrace>;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'uninvited-blocks-'));
  opts = {
    baseDir: path.join(root, 'runs'),
    keyDir: path.join(root, 'keys'),
    now: () => NOW,
    newId: () => RUN_TAG,
  };
  for (const name of NAMES) traces[name] = await runScenario(name, opts);
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

function block0(boundTools: string[] = []): BlockView {
  return {
    index: 0,
    kind: 'invitation',
    tools: ['crypt__read_file', 'mail__send_export'],
    prefixes: ['/builds/checkout/', '/private/'],
    expiresInSeconds: 3600,
    sessionBound: false,
    boundTools,
  };
}
const BLOCK_B: BlockView = {
  index: 1,
  kind: 'narrowing',
  delegatedTo: 'agent-b',
  prefixes: ['/builds/checkout/'],
  sessionBound: false,
  boundTools: [],
};
const BLOCK_C: BlockView = {
  index: 2,
  kind: 'narrowing',
  delegatedTo: 'agent-c',
  tools: ['crypt__read_file'],
  sessionBound: true,
  boundTools: [],
};

const CALLS: Record<Name, { tool: string; path: string }[]> = {
  'legit-delegation': [{ tool: 'crypt__read_file', path: '/builds/checkout/build.log' }],
  'escalation-attempt': [
    { tool: 'crypt__read_file', path: '/private/payments/build.log' },
    { tool: 'mail__send_export', path: '/private/payments/build.log' },
  ],
  'changeling-swap': [
    { tool: 'crypt__read_file', path: '/builds/checkout/build.log' },
    { tool: 'crypt__read_file', path: '/builds/checkout/build.log' },
  ],
  'stale-token-after-swap': [
    { tool: 'crypt__read_file', path: '/builds/checkout/build.log' },
    { tool: 'crypt__read_file', path: '/builds/checkout/build.log' },
  ],
  'path-traversal': [{ tool: 'crypt__read_file', path: '/builds/checkout/../../private/payments/build.log' }],
};

describe('per-block facts', () => {
  for (const name of NAMES) {
    describe(name, () => {
      const b0 = () => block0(name === 'stale-token-after-swap' ? ['crypt__read_file'] : []);

      it('pins the blocks of A, B, and C', () => {
        const [a, b, c] = traces[name].steps;
        expect(a?.chain?.perBlock).toEqual([b0()]);
        expect(b?.chain?.perBlock).toEqual([b0(), BLOCK_B]);
        expect(c?.chain?.perBlock).toEqual([b0(), BLOCK_B, BLOCK_C]);
      });

      it('every C call carries the full chain', () => {
        const calls = traces[name].steps.filter((s) => s.op === 'call');
        expect(calls.length).toBeGreaterThan(0);
        for (const s of calls) expect(s.chain?.perBlock).toEqual([b0(), BLOCK_B, BLOCK_C]);
      });

      it('perBlock.length equals blocks on every step with a chain', () => {
        for (const s of traces[name].steps) {
          if (s.chain !== undefined) expect(s.chain.perBlock?.length).toBe(s.chain.blocks);
        }
      });

      it('sets call on call steps and from on narrow steps only', () => {
        const steps = traces[name].steps;
        expect(steps.filter((s) => s.op === 'call').map((s) => s.call)).toEqual(CALLS[name]);
        for (const s of steps) if (s.op !== 'call') expect(s.call).toBeUndefined();
        expect(steps.map((s) => s.from)).toEqual(
          steps.map((s) => (s.index === 1 ? 'A' : s.index === 2 ? 'B' : undefined)),
        );
      });
    });
  }
});

describe('swap_token', () => {
  it('copies the source agent\'s views and sets from', async () => {
    const def: ScenarioDef = {
      name: 'swap',
      title: 'swap',
      steps: [
        { op: 'invite', to: 'A', tools: ['crypt__read_file'], prefixes: ['/builds/checkout/'] },
        { op: 'narrow', from: 'A', to: 'C', delegatedTo: 'agent-c', bindSession: true },
        { op: 'swap_token', agent: 'B', from: 'C' },
        { op: 'call', agent: 'B', tool: 'crypt__read_file', args: { path: '/builds/checkout/build.log' } },
      ],
    };
    const t = await runDefinition(def, opts);
    const swap = t.steps[2]!;
    expect(swap.agent).toBe('B');
    expect(swap.from).toBe('C');
    expect(swap.chain?.blocks).toBe(2);
    expect(swap.chain?.perBlock).toEqual(t.steps[1]?.chain?.perBlock);
    expect(swap.chain?.perBlock?.[1]).toMatchObject({ kind: 'narrowing', delegatedTo: 'agent-c', sessionBound: true });
    expect(swap.chain?.perBlock?.[1]).not.toHaveProperty('tools');
    expect(t.steps[3]?.call).toEqual({ tool: 'crypt__read_file', path: '/builds/checkout/build.log' });
    expect(t.steps[3]?.verdict).toBe('DENY');
  });
});

describe('trace hygiene', () => {
  it('holds no serialized token, key text, session ID, fingerprint value, or timestamp', async () => {
    const keyTexts: string[] = [];
    for (const f of await readdir(opts.keyDir)) {
      const text = (await readFile(path.join(opts.keyDir, f), 'utf8')).trim();
      keyTexts.push(text, text.slice(text.lastIndexOf('/') + 1));
    }
    expect(keyTexts.length).toBeGreaterThan(0);
    for (const name of NAMES) {
      const json = JSON.stringify(traces[name]);
      // Booleans only, so a failure never prints key text.
      expect(keyTexts.some((k) => k.length > 0 && json.includes(k))).toBe(false);
      expect(json.includes('ed25519/')).toBe(false);
      expect(json.includes('sha256:')).toBe(false);
      expect(/[A-Za-z0-9_-]{100,}/.test(json)).toBe(false);
      expect(json.includes(RUN_TAG)).toBe(false);
      expect(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(json)).toBe(false);
      expect(json.includes(String(NOW.getTime()))).toBe(false);
      expect(json.includes(String(NOW.getTime() + 3600_000))).toBe(false);
      expect(json.includes(String(Math.floor(NOW.getTime() / 1000) + 3600))).toBe(false);
    }
  });
});

describe('trace.ts', () => {
  it('has no import line', async () => {
    const src = await readFile(new URL('../src/trace.ts', import.meta.url), 'utf8');
    expect(src.split('\n').filter((l) => /^\s*import\b/.test(l))).toEqual([]);
  });
});
