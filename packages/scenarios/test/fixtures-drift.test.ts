import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runScenario } from '../src/runner.js';
import type { ScenarioTrace, TraceStep } from '../src/trace.js';
import { FIXTURES, SCENARIO_NAMES } from './fixtures/traces.js';
import type { ScenarioName } from './fixtures/traces.js';
import { SCENARIOS } from '../src/registry.js';

let root: string;
const real = {} as Record<ScenarioName, ScenarioTrace>;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'uninvited-drift-'));
  for (const name of SCENARIO_NAMES) {
    real[name] = await runScenario(name, { baseDir: path.join(root, 'runs'), keyDir: path.join(root, 'keys') });
  }
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** The fields the dashboard draws from; a fixture must agree with the runner on each of them. */
function project(s: TraceStep) {
  return {
    index: s.index,
    agent: s.agent,
    op: s.op,
    verdict: s.verdict,
    reasons: s.reasons,
    from: s.from,
    call: s.call,
    chain: s.chain,
    diffFields: s.audit.map((a) => a.diff?.map((d) => d.field)),
  };
}

describe('fixture drift', () => {
  it('covers every named scenario', () => {
    expect([...SCENARIO_NAMES]).toEqual(SCENARIOS.map((s) => s.name));
    expect(Object.keys(FIXTURES)).toEqual([...SCENARIO_NAMES]);
  });

  for (const name of SCENARIO_NAMES) {
    it(`${name}: the fixture matches the real runner step by step`, () => {
      const fixture = FIXTURES[name];
      const trace = real[name];
      expect(fixture.scenario).toBe(name);
      expect({ title: fixture.title, allowed: fixture.allowed, denied: fixture.denied }).toEqual({
        title: trace.title,
        allowed: trace.allowed,
        denied: trace.denied,
      });
      expect(fixture.steps.length).toBe(trace.steps.length);
      for (const [i, step] of trace.steps.entries()) {
        expect(project(fixture.steps[i]!), `${name} step ${i}`).toEqual(project(step));
      }
    });
  }

  it('changeling-swap: the last step carries the description diff', () => {
    const last = FIXTURES['changeling-swap'].steps.at(-1)!;
    expect(last.audit[0]?.diff?.map((d) => d.field)).toEqual(['description']);
  });
});
