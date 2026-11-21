import { describe, expect, it } from 'vitest';
import { FIXTURES, SCENARIO_NAMES, traceEvents } from './events';

describe('traceEvents', () => {
  it.each(SCENARIO_NAMES)('%s: run_started, one trace per step, run_finished, increasing ids', (name) => {
    const trace = FIXTURES[name];
    const events = traceEvents(trace);
    expect(events.map((e) => e.type)).toEqual(['run_started', ...trace.steps.map(() => 'trace'), 'run_finished']);
    expect(events[0]?.data).toEqual({ scenario: name, title: trace.title });
    expect(events.slice(1, -1).map((e) => e.data)).toEqual(trace.steps);
    expect(events.at(-1)?.data).toEqual({ scenario: name, allowed: trace.allowed, denied: trace.denied });
    const ids = events.map((e) => e.id);
    for (let i = 1; i < ids.length; i++) expect(ids[i]!).toBeGreaterThan(ids[i - 1]!);
  });

  it('starts at firstId so two runs keep distinct ids', () => {
    const first = traceEvents(FIXTURES['legit-delegation']);
    const second = traceEvents(FIXTURES['escalation-attempt'], first.length + 1);
    expect(second[0]?.id).toBe(first.at(-1)!.id + 1);
  });
});
