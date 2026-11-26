// Pure helpers for scripts/fresh-clone-check.mjs. Node built-ins only; no I/O here.

export const STEP_NAMES = ['install', 'typecheck', 'build', 'test', 'scenario', 'ui'];
export const SCENARIO_NAMES = [
  'legit-delegation',
  'escalation-attempt',
  'changeling-swap',
  'stale-token-after-swap',
  'path-traversal',
];
export const DEFAULT_SCENARIO = 'legit-delegation';

/** Command that starts the console after the `ui` step's build; the runner spawns it. */
export const UI_START_COMMAND = 'node packages/gateway/bin/uninvited.mjs ui --port 0';

const FIXED = {
  install: 'pnpm install --frozen-lockfile',
  typecheck: 'pnpm -r typecheck',
  build: 'pnpm -r build',
  test: 'pnpm test',
  ui: 'pnpm --filter @uninvited/dashboard build:console',
};

const BASE_ENV = { COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', NO_COLOR: '1' };

function fail(message) {
  return { ok: false, message };
}

/**
 * @param {string[]} argv
 * @param {string} cwd default clone source
 */
export function parseArgs(argv, cwd) {
  try {
    if (!Array.isArray(argv)) return fail('arguments must be an array');
    let source = cwd;
    let keep = false;
    let scenario = DEFAULT_SCENARIO;
    let steps = STEP_NAMES.slice();
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === '--keep') {
        keep = true;
      } else if (arg === '--source' || arg === '--scenario' || arg === '--only') {
        const value = argv[i + 1];
        if (typeof value !== 'string' || value === '' || value.startsWith('--')) {
          return fail(`missing value for ${arg}`);
        }
        i++;
        if (arg === '--source') {
          source = value;
        } else if (arg === '--scenario') {
          if (!SCENARIO_NAMES.includes(value)) return fail('unknown scenario');
          scenario = value;
        } else {
          const names = value.split(',');
          if (!names.every((n) => STEP_NAMES.includes(n))) return fail('unknown step');
          steps = STEP_NAMES.filter((n) => names.includes(n));
        }
      } else {
        return fail('unknown flag');
      }
    }
    if (typeof source !== 'string' || source === '') return fail('missing source');
    return { ok: true, options: { source, keep, scenario, steps } };
  } catch {
    return fail('invalid arguments');
  }
}

/** Constant command strings, in fixed step order, plus a known scenario name. */
export function planSteps(options) {
  return STEP_NAMES.filter((name) => options.steps.includes(name)).map((name) => ({
    name,
    command: name === 'scenario' ? `pnpm scenario ${options.scenario}` : FIXED[name],
    env: name === 'test' ? { ...BASE_ENV, FC_NUM_RUNS: '100' } : { ...BASE_ENV },
  }));
}

/** One PASS, FAIL, or SKIP line per result; exit 1 if any result failed. */
export function formatReport(results) {
  const lines = results.map((r) => {
    const label = r.status === 'pass' ? 'PASS' : r.status === 'fail' ? 'FAIL' : 'SKIP';
    const ms = Number.isFinite(r.ms) ? Math.max(0, Math.round(r.ms)) : 0;
    return `${label}  ${String(r.name).replace(/[\r\n]/g, ' ')}  ${ms} ms`;
  });
  const exitCode = results.some((r) => r.status === 'fail') ? 1 : 0;
  return { text: lines.join('\n'), exitCode };
}
