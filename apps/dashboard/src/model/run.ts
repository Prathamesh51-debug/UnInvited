import type { TraceStep } from '@uninvited/scenarios/trace';
import type { SandboxEvent } from '../api';

export interface CurrentRun {
  /** Title of the latest `run_started` event (its scenario name when it has no title). */
  title?: string;
  /** Scenario name of the latest `run_started` event. */
  scenario?: string;
  /** Steps of the `trace` events after the latest `run_started`, in event order. */
  steps: TraceStep[];
}

/**
 * Pure: the run the visuals show. Events are deduped by id (first one wins, as in the event log),
 * then only `trace` events after the latest `run_started` count. With no `run_started`, every
 * `trace` event counts.
 */
export function currentRun(events: readonly SandboxEvent[]): CurrentRun {
  const seen = new Set<number>();
  const unique: SandboxEvent[] = [];
  for (const e of events) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    unique.push(e);
  }

  let start = 0;
  const run: CurrentRun = { steps: [] };
  for (let i = unique.length - 1; i >= 0; i--) {
    const e = unique[i];
    if (e?.type === 'run_started') {
      start = i + 1;
      run.scenario = e.data.scenario;
      run.title = e.data.title ?? e.data.scenario;
      break;
    }
  }
  for (const e of unique.slice(start)) {
    if (e.type === 'trace') run.steps.push(e.data);
  }
  return run;
}
