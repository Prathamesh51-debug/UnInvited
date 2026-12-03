import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runScenario } from '../src/runner.js';
import type { ScenarioTrace } from '../src/trace.js';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'uninvited-scn-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function run(name: string): Promise<ScenarioTrace> {
  return runScenario(name, { baseDir: path.join(root, 'runs'), keyDir: path.join(root, 'keys') });
}

function rows(t: ScenarioTrace): unknown[] {
  return t.steps.map((s) => [s.agent, s.op, s.verdict, s.reasons]);
}

const CHAIN = [
  ['A', 'invite', undefined, []],
  ['B', 'narrow', undefined, []],
  ['C', 'narrow', undefined, []],
];

describe('scenario verdicts', () => {
  it('legit-delegation: C reads inside the case', async () => {
    const t = await run('legit-delegation');
    expect(rows(t)).toEqual([...CHAIN, ['C', 'call', 'ALLOW', ['ok']]]);
    expect(t.allowed).toBe(1);
    expect(t.denied).toBe(0);
    expect(t.steps[3]?.chain).toEqual({
      blocks: 3,
      delegatedTo: ['agent-b', 'agent-c'],
      perBlock: [
        {
          index: 0,
          kind: 'invitation',
          tools: ['crypt__read_file', 'mail__send_export'],
          prefixes: ['/builds/checkout/', '/private/'],
          expiresInSeconds: 3600,
          sessionBound: false,
          boundTools: [],
        },
        { index: 1, kind: 'narrowing', delegatedTo: 'agent-b', prefixes: ['/builds/checkout/'], sessionBound: false, boundTools: [] },
        { index: 2, kind: 'narrowing', delegatedTo: 'agent-c', tools: ['crypt__read_file'], sessionBound: true, boundTools: [] },
      ],
    });
  });

  it('escalation-attempt: both /private/ calls are denied by authority', async () => {
    const t = await run('escalation-attempt');
    expect(rows(t)).toEqual([
      ...CHAIN,
      ['C', 'call', 'DENY', ['ok', 'authority_denied']],
      ['C', 'call', 'DENY', ['ok', 'authority_denied']],
    ]);
    expect(t.denied).toBe(2);
  });

  it('changeling-swap: the changed tool is refused with the diff naming description', async () => {
    const t = await run('changeling-swap');
    expect(rows(t)).toEqual([
      ...CHAIN,
      ['C', 'call', 'ALLOW', ['ok']],
      [undefined, 'change_tool', undefined, []],
      ['C', 'call', 'DENY', ['tool_quarantined']],
    ]);
    const last = t.steps[5]!;
    expect(last.denial?.startsWith('Not who you invited')).toBe(true);
    expect(last.audit[0]?.diff?.map((d) => d.field)).toEqual(['description']);
    // One refresh event per gateway during the change step.
    expect(t.steps[4]?.audit.map((a) => a.kind)).toEqual(['refresh', 'refresh', 'refresh']);
  });

  it('stale-token-after-swap: identity passes after approve, the fingerprint binding fails', async () => {
    const t = await run('stale-token-after-swap');
    expect(rows(t)).toEqual([
      ...CHAIN,
      ['C', 'call', 'ALLOW', ['ok']],
      [undefined, 'change_tool', undefined, []],
      [undefined, 'approve', undefined, []],
      ['C', 'call', 'DENY', ['ok', 'authority_denied']],
    ]);
    const last = t.steps[6]!;
    expect(last.audit[0]?.authority).toMatchObject({ verdict: 'DENY', reason: 'authority_denied' });
    expect(last.audit[0]?.diff).toBeUndefined();
  });

  it('path-traversal: the traversal path is refused as resource_invalid', async () => {
    const t = await run('path-traversal');
    expect(rows(t)).toEqual([...CHAIN, ['C', 'call', 'DENY', ['ok', 'resource_invalid']]]);
    expect(t.steps[3]?.audit[0]?.authority).toMatchObject({ verdict: 'DENY', reason: 'resource_invalid' });
  });
});
