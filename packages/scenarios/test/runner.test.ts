import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ScenarioError, UnknownScenarioError, runDefinition, runScenario } from '../src/runner.js';
import type { RunOptions } from '../src/runner.js';
import type { AuditView, ScenarioDef, StepDef, TraceStep } from '../src/trace.js';

let root: string;
let opts: RunOptions;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'uninvited-run-'));
  opts = { baseDir: path.join(root, 'runs'), keyDir: path.join(root, 'keys'), newId: () => 'deadbeef' };
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const READ: StepDef = { op: 'call', agent: 'C', tool: 'crypt__read_file', args: { path: '/case/42/notes.md' } };
const INVITE: StepDef = {
  op: 'invite',
  to: 'A',
  tools: ['crypt__read_file'],
  prefixes: ['/case/42/'],
};

async function runsLeft(): Promise<string[]> {
  return existsSync(opts.baseDir) ? readdir(opts.baseDir) : [];
}

describe('runner', () => {
  it('two runs give equal traces', async () => {
    const a = await runScenario('changeling-swap', opts);
    const b = await runScenario('changeling-swap', { ...opts, newId: () => 'cafebabe' });
    expect(b).toEqual(a);
  });

  it('the trace holds no token text, key text, or session ID', async () => {
    const trace = await runScenario('stale-token-after-swap', opts);
    const json = JSON.stringify(trace);
    expect(json).not.toContain('deadbeef');
    expect(json).not.toMatch(/ed25519/);
    // Tool fingerprints (sha256:<64 hex>) are public; anything else this long would look like a token.
    expect(json.replace(/sha256:[0-9a-f]{64}/g, '')).not.toMatch(/[A-Za-z0-9_-]{50,}/);
    const keyFiles = await readdir(opts.keyDir);
    expect(keyFiles.length).toBeGreaterThan(0);
    for (const f of keyFiles) {
      const text = (await readFile(path.join(opts.keyDir, f), 'utf8')).trim();
      if (text.length >= 16) expect(json).not.toContain(text);
    }
  });

  it('onStep and onAudit fire in order and match the trace', async () => {
    const steps: TraceStep[] = [];
    const audits: [string, AuditView][] = [];
    const trace = await runScenario('changeling-swap', {
      ...opts,
      onStep: (s) => steps.push(s),
      onAudit: (agent, e) => audits.push([agent, e]),
    });
    expect(steps).toEqual(trace.steps);
    expect(steps.map((s) => s.index)).toEqual([0, 1, 2, 3, 4, 5]);
    const fromSteps = trace.steps.flatMap((s) => s.audit);
    expect(audits.map(([, e]) => e).sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)))).toEqual(
      [...fromSteps].sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y))),
    );
    expect(audits.filter(([, e]) => e.kind === 'refresh').map(([a]) => a).sort()).toEqual(['A', 'B', 'C']);
  });

  it('abort stops the run with ScenarioError and removes the run directory', async () => {
    const ctl = new AbortController();
    const err = await runScenario('changeling-swap', {
      ...opts,
      signal: ctl.signal,
      onStep: (s) => {
        if (s.index === 1) ctl.abort();
      },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ScenarioError);
    expect((err as ScenarioError).code).toBe('aborted');
    expect((err as ScenarioError).stepIndex).toBe(2);
    expect(await runsLeft()).toEqual([]);
  });

  it('a failing setup gives ScenarioError without secrets and cleans up', async () => {
    const keyFile = path.join(root, 'not-a-dir');
    await writeFile(keyFile, 'x');
    const err = await runScenario('legit-delegation', { ...opts, keyDir: keyFile }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ScenarioError);
    const e = err as ScenarioError;
    expect(e.code).toBe('setup_failed');
    expect(e.message).not.toContain(root);
    expect(e.cause).toBeUndefined();
    expect(await runsLeft()).toEqual([]);
  });

  it('an unknown scenario throws UnknownScenarioError and creates no directory', async () => {
    await expect(runScenario('nope', opts)).rejects.toBeInstanceOf(UnknownScenarioError);
    await expect(runScenario('__proto__', opts)).rejects.toBeInstanceOf(UnknownScenarioError);
    expect(existsSync(opts.baseDir)).toBe(false);
    expect(existsSync(opts.keyDir)).toBe(false);
  });

  it('writes only under baseDir and keyDir, and leaves no run directory', async () => {
    await runScenario('legit-delegation', opts);
    expect((await readdir(root)).sort()).toEqual(['keys', 'runs']);
    expect(await runsLeft()).toEqual([]);
  });

  it('swap_token: C\'s session-bound token is denied in B\'s session', async () => {
    const def: ScenarioDef = {
      name: 'swap',
      title: 'swap',
      steps: [
        INVITE,
        { op: 'narrow', from: 'A', to: 'B', delegatedTo: 'agent-b', prefixes: ['/case/42/'] },
        { op: 'narrow', from: 'B', to: 'C', delegatedTo: 'agent-c', bindSession: true },
        READ,
        { op: 'swap_token', agent: 'B', from: 'C' },
        { op: 'call', agent: 'B', tool: 'crypt__read_file', args: { path: '/case/42/notes.md' } },
      ],
    };
    const t = await runDefinition(def, opts);
    expect(t.steps[3]?.verdict).toBe('ALLOW');
    expect(t.steps[5]?.verdict).toBe('DENY');
    expect(t.steps[5]?.reasons).toContain('authority_denied');
  });

  it('a session bound at two hops is denied in both sessions', async () => {
    const def: ScenarioDef = {
      name: 'two-hop',
      title: 'two-hop',
      steps: [
        INVITE,
        { op: 'narrow', from: 'A', to: 'B', delegatedTo: 'agent-b', bindSession: true },
        { op: 'narrow', from: 'B', to: 'C', delegatedTo: 'agent-c', bindSession: true },
        READ,
        { op: 'swap_token', agent: 'B', from: 'C' },
        { op: 'call', agent: 'B', tool: 'crypt__read_file', args: { path: '/case/42/notes.md' } },
      ],
    };
    const t = await runDefinition(def, opts);
    expect(t.steps[3]?.verdict).toBe('DENY');
    expect(t.steps[5]?.verdict).toBe('DENY');
  });
});
