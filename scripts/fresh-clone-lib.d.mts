export type StepName = 'install' | 'typecheck' | 'build' | 'test' | 'scenario' | 'ui';
export interface Options {
  source: string;
  keep: boolean;
  scenario: string;
  steps: StepName[];
}
export type Parsed = { ok: true; options: Options } | { ok: false; message: string };
export interface Step {
  name: StepName;
  command: string;
  env: Record<string, string>;
}
export interface StepResult {
  name: StepName;
  status: 'pass' | 'fail' | 'skipped';
  ms: number;
}

export const STEP_NAMES: readonly StepName[];
export const SCENARIO_NAMES: readonly string[];
export const DEFAULT_SCENARIO: string;
export const UI_START_COMMAND: string;

export function parseArgs(argv: string[], cwd: string): Parsed;
export function planSteps(options: Options): Step[];
export function formatReport(results: StepResult[]): { text: string; exitCode: 0 | 1 };
