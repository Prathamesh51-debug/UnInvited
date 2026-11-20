import type { ScenarioTrace } from '@uninvited/scenarios/trace';
import type { DashboardApi, SandboxEvent } from '../src/api';

export interface FakeApi extends DashboardApi {
  emit(e: SandboxEvent): void;
  created: number;
  resets: number;
  closed: number;
  runs: string[];
  runError: Error | null;
  runGate: Promise<void> | null;
}

export function makeFakeApi(): FakeApi {
  let handler: ((e: SandboxEvent) => void) | null = null;
  const api: FakeApi = {
    created: 0,
    resets: 0,
    closed: 0,
    runs: [],
    runError: null,
    runGate: null,
    emit(e) {
      handler?.(e);
    },
    async scenarios() {
      return [
        { name: 'legit-delegation', title: 'Legit delegation' },
        { name: 'changeling-swap', title: 'Changeling swap' },
      ];
    },
    async createSandbox() {
      api.created += 1;
      return `sbx-${api.created}`;
    },
    async runScenario(_id, name) {
      api.runs.push(name);
      if (api.runGate) await api.runGate;
      if (api.runError) throw api.runError;
      return { name, steps: [] } as unknown as ScenarioTrace;
    },
    async reset() {
      api.resets += 1;
    },
    openEvents(_id, onEvent) {
      handler = onEvent;
      return () => {
        api.closed += 1;
        handler = null;
      };
    },
  };
  return api;
}
