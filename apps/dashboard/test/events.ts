import type { ScenarioTrace } from '@uninvited/scenarios/trace';
import type { SandboxEvent } from '../src/api';

export { FIXTURES, SCENARIO_NAMES } from '../../../packages/scenarios/test/fixtures/traces';
export type { ScenarioName } from '../../../packages/scenarios/test/fixtures/traces';

/**
 * The event stream a sandbox sends for one run: `run_started`, one `trace` event per step, then
 * `run_finished`. Ids increase from `firstId`, so two runs in one list keep distinct ids.
 */
export function traceEvents(trace: ScenarioTrace, firstId = 1): SandboxEvent[] {
  let id = firstId;
  const events: SandboxEvent[] = [{ id: id++, type: 'run_started', data: { scenario: trace.scenario, title: trace.title } }];
  for (const step of trace.steps) events.push({ id: id++, type: 'trace', data: step });
  events.push({
    id: id++,
    type: 'run_finished',
    data: { scenario: trace.scenario, allowed: trace.allowed, denied: trace.denied },
  });
  return events;
}
