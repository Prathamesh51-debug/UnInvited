import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { formatTrace } from './format.js';
import { runScenario, UnknownScenarioError } from './runner.js';
import { SCENARIO_NAMES } from './registry.js';
import type { RunOptions } from './runner.js';
import type { ScenarioTrace } from './trace.js';

export interface CliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

export interface CliDeps {
  run?: (name: string, opts: RunOptions) => Promise<ScenarioTrace>;
  tmpRoot?: string;
}

const USAGE = `usage: pnpm scenario <name>\nscenarios: ${SCENARIO_NAMES.join(', ')}`;

/** Exit codes: 0 ok, 1 unexpected error, 2 usage. */
export async function main(argv: string[], io: CliIo, deps: CliDeps = {}): Promise<number> {
  const name = argv[0];
  if (argv.length !== 1 || name === undefined || !(SCENARIO_NAMES as readonly string[]).includes(name)) {
    io.stderr(USAGE);
    return 2;
  }
  const run = deps.run ?? runScenario;
  let dir: string | undefined;
  try {
    dir = await mkdtemp(path.join(deps.tmpRoot ?? tmpdir(), 'uninvited-cli-'));
    const trace = await run(name, { baseDir: path.join(dir, 'runs'), keyDir: path.join(dir, 'keys') });
    for (const line of formatTrace(trace)) io.stdout(line);
    return 0;
  } catch (e) {
    if (e instanceof UnknownScenarioError) {
      io.stderr(USAGE);
      return 2;
    }
    io.stderr(`scenario failed: ${e instanceof Error ? e.name : 'error'}`);
    return 1;
  } finally {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
}

export async function cliEntry(argv: string[]): Promise<number> {
  return main(argv, {
    stdout: (l) => process.stdout.write(`${l}\n`),
    stderr: (l) => process.stderr.write(`${l}\n`),
  });
}
