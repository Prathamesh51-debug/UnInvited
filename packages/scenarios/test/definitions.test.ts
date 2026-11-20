import { describe, expect, it } from 'vitest';
import { SCENARIO_NAMES, SCENARIOS, lookupScenario } from '../src/registry.js';
import type { AgentId } from '../src/trace.js';

const TOOLS = ['crypt__read_file', 'mail__send_export'];

describe('scenario definitions', () => {
  it('names match SCENARIO_NAMES', () => {
    expect(SCENARIOS.map((s) => s.name)).toEqual([...SCENARIO_NAMES]);
    for (const name of SCENARIO_NAMES) expect(lookupScenario(name)?.name).toBe(name);
  });

  it.each([...SCENARIO_NAMES])('%s: first step invites, narrows come from holders', (name) => {
    const def = lookupScenario(name)!;
    expect(def.steps[0]?.op).toBe('invite');
    const holders = new Set<AgentId>();
    for (const step of def.steps) {
      if (step.op === 'invite') holders.add(step.to);
      if (step.op === 'narrow') {
        expect(holders.has(step.from)).toBe(true);
        holders.add(step.to);
      }
      if (step.op === 'swap_token') expect(holders.has(step.from)).toBe(true);
    }
  });

  it.each([...SCENARIO_NAMES])('%s: tools are known and prefixes end in /', (name) => {
    for (const step of lookupScenario(name)!.steps) {
      if (step.op === 'invite' || step.op === 'narrow') {
        for (const t of step.op === 'invite' ? step.tools : (step.tools ?? [])) {
          expect(TOOLS).toContain(t);
        }
        for (const p of step.prefixes ?? []) expect(p.endsWith('/')).toBe(true);
      }
      if (step.op === 'call') expect(TOOLS).toContain(step.tool);
    }
  });

  it('rejects prototype keys, empty, and unknown names', () => {
    for (const n of ['__proto__', 'constructor', 'toString', '', 'nope']) {
      expect(lookupScenario(n)).toBeUndefined();
    }
  });
});
