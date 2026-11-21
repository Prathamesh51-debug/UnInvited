import { describe, it, expect } from 'vitest';
import { currentRun } from '../src/model/run';
import { FIXTURES, traceEvents } from './events';

describe('currentRun', () => {
  it('returns the title and every step of one run', () => {
    const trace = FIXTURES['escalation-attempt'];
    const run = currentRun(traceEvents(trace));
    expect(run.title).toBe('Escalation attempt');
    expect(run.scenario).toBe('escalation-attempt');
    expect(run.steps).toEqual(trace.steps);
  });

  it('shows only the second of two runs in one event list', () => {
    const first = traceEvents(FIXTURES['legit-delegation'], 1);
    const second = traceEvents(FIXTURES['changeling-swap'], first.length + 1);
    const run = currentRun([...first, ...second]);
    expect(run.scenario).toBe('changeling-swap');
    expect(run.title).toBe('Changeling swap');
    expect(run.steps).toEqual(FIXTURES['changeling-swap'].steps);
  });

  it('dedupes events by id, keeping the first', () => {
    const events = traceEvents(FIXTURES['legit-delegation']);
    const run = currentRun([...events, ...events]);
    expect(run.steps).toEqual(FIXTURES['legit-delegation'].steps);
  });

  it('a duplicate run_started id does not restart the run', () => {
    const events = traceEvents(FIXTURES['legit-delegation']);
    const replayed = events[0];
    if (replayed === undefined) throw new Error('no events');
    const run = currentRun([...events, replayed]);
    expect(run.steps).toHaveLength(FIXTURES['legit-delegation'].steps.length);
  });

  it('is empty for no events and uses the scenario name when the title is missing', () => {
    expect(currentRun([])).toEqual({ steps: [] });
    const run = currentRun([{ id: 1, type: 'run_started', data: { scenario: 'path-traversal' } }]);
    expect(run).toEqual({ title: 'path-traversal', scenario: 'path-traversal', steps: [] });
  });
});
