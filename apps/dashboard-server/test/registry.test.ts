import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ScenarioTrace, TraceStep } from '@uninvited/scenarios/trace';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRegistry, randomSandboxId } from '../src/registry.js';
import type { Registry, RunnerOptions, SandboxEvent } from '../src/registry.js';

const step = (index: number): TraceStep => ({ index, op: 'call', label: `s${index}`, reasons: [], audit: [] });
const traceOf = (name: string): ScenarioTrace => ({ scenario: name, title: name, steps: [], allowed: 0, denied: 0 });

let base: string;
let clock: number;
let counter: number;
let registry: Registry;
let gate: Promise<void> | undefined;

const idOf = (n: number): string => String(n).padStart(22, 'a');

function make(over: Partial<{ max: number; ttl: number; timeout: number; buffered: number; subs: number }> = {}): Registry {
  registry = createRegistry({
    baseDir: base,
    maxSandboxes: over.max ?? 3,
    ttlMs: over.ttl ?? 1000,
    maxBuffered: over.buffered ?? 500,
    runTimeoutMs: over.timeout ?? 20_000,
    maxSubscribers: over.subs ?? 5,
    now: () => clock,
    newId: () => idOf(++counter),
    runner: async (name: string, o: RunnerOptions) => {
      o.onStep?.(step(0));
      o.onAudit?.('A', { kind: 'k', reasons: [] });
      if (gate !== undefined) {
        await Promise.race([
          gate,
          new Promise<void>((_, rej) => o.signal?.addEventListener('abort', () => rej(new Error('aborted')))),
        ]);
      }
      if (name === 'boom') throw new Error('boom');
      return traceOf(name);
    },
  });
  return registry;
}

async function created(r: Registry): Promise<string> {
  const c = await r.create();
  if (!c.ok) throw new Error('create failed');
  return c.id;
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'sbx-registry-test-'));
  clock = 1_000_000;
  counter = 0;
  gate = undefined;
});

afterEach(async () => {
  await registry?.close();
  await rm(base, { recursive: true, force: true });
});

describe('registry', () => {
  it('generates 22-character base64url IDs', () => {
    expect(randomSandboxId()).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('enforces the cap and frees a slot after expiry', async () => {
    const r = make({ max: 2 });
    await created(r);
    await created(r);
    expect(await r.create()).toEqual({ ok: false, reason: 'capacity' });
    clock += 1000;
    expect((await r.create()).ok).toBe(true);
  });

  it('does not create a sandbox once close starts', async () => {
    const r = make();
    const creation = r.create();
    await r.close();
    expect(await creation).toEqual({ ok: false, reason: 'capacity' });
    expect(await readdir(base)).toEqual([]);
  });

  it('removes a directory if shutdown starts during creation', async () => {
    const r = make();
    const creation = r.create();
    await Promise.resolve();
    await Promise.resolve();
    expect(counter).toBe(1);
    await r.close();
    expect(await creation).toEqual({ ok: false, reason: 'capacity' });
    expect(await readdir(base)).toEqual([]);
  });

  it('expires by TTL, deletes the directory, and then reports not_found', async () => {
    const r = make();
    const id = await created(r);
    const dir = join(base, `sbx-${id}`);
    expect(existsSync(dir)).toBe(true);
    clock += 1000;
    expect(await r.run(id, 'x')).toEqual({ ok: false, reason: 'not_found' });
    await r.sweep();
    expect(existsSync(dir)).toBe(false);
    expect(await r.run(id, 'x')).toEqual({ ok: false, reason: 'not_found' });
  });

  it('sweep removes only idle sandboxes', async () => {
    const r = make();
    const a = await created(r);
    clock += 600;
    const b = await created(r);
    clock += 600;
    expect(await r.sweep()).toBe(1);
    expect(existsSync(join(base, `sbx-${a}`))).toBe(false);
    expect(existsSync(join(base, `sbx-${b}`))).toBe(true);
  });

  it('gives the same result for malformed, unknown, and expired IDs', async () => {
    const r = make();
    const id = await created(r);
    clock += 1000;
    const results = await Promise.all(['short', '../../etc', idOf(999), id].map((x) => r.run(x, 'x')));
    for (const res of results) expect(res).toEqual({ ok: false, reason: 'not_found' });
    expect(r.subscribe('nope', 0, () => undefined)).toBeUndefined();
    expect(await r.reset('nope')).toBe('not_found');
  });

  it('runs a scenario and publishes events with increasing IDs', async () => {
    const r = make();
    const id = await created(r);
    const seen: SandboxEvent[] = [];
    r.subscribe(id, 0, (e) => seen.push(e));
    const res = await r.run(id, 'legit');
    expect(res.ok).toBe(true);
    expect(seen.map((e) => e.type)).toEqual(['run_started', 'trace', 'audit', 'run_finished']);
    expect(seen.map((e) => e.id)).toEqual([1, 2, 3, 4]);
  });

  it('replays events after a lastEventId and caps the buffer', async () => {
    const r = make({ buffered: 3 });
    const id = await created(r);
    await r.run(id, 'a');
    const replay: number[] = [];
    r.subscribe(id, 0, (e) => replay.push(e.id));
    expect(replay).toEqual([2, 3, 4]);
    const after: number[] = [];
    r.subscribe(id, 3, (e) => after.push(e.id));
    expect(after).toEqual([4]);
  });

  it('reports busy for a second run and for reset while running', async () => {
    const r = make();
    const id = await created(r);
    let release!: () => void;
    gate = new Promise<void>((res) => (release = res));
    const first = r.run(id, 'a');
    expect(await r.run(id, 'b')).toEqual({ ok: false, reason: 'busy' });
    expect(await r.reset(id)).toBe('busy');
    release();
    expect((await first).ok).toBe(true);
  });

  it('reset clears the buffer, sends reset, and recreates the key directory', async () => {
    const r = make();
    const id = await created(r);
    await r.run(id, 'a');
    await mkdir(join(base, `sbx-${id}`, 'run-abc'), { recursive: true });
    const seen: SandboxEvent[] = [];
    r.subscribe(id, 0, (e) => seen.push(e));
    seen.length = 0;
    expect(await r.reset(id)).toBe('ok');
    expect(seen.map((e) => e.type)).toEqual(['reset']);
    expect(existsSync(join(base, `sbx-${id}`, 'run-abc'))).toBe(false);
    expect(existsSync(join(base, `sbx-${id}`, 'keys'))).toBe(true);
    const replay: string[] = [];
    r.subscribe(id, 0, (e) => replay.push(e.type));
    expect(replay).toEqual(['reset']);
  });

  it('limits subscribers to 5 and unsubscribe frees a slot', async () => {
    const r = make();
    const id = await created(r);
    const offs = Array.from({ length: 5 }, () => r.subscribe(id, 0, () => undefined));
    expect(offs.every((o) => o !== undefined)).toBe(true);
    expect(r.subscribe(id, 0, () => undefined)).toBeUndefined();
    offs[0]?.();
    expect(r.subscribe(id, 0, () => undefined)).toBeDefined();
  });

  it('stops delivering after unsubscribe', async () => {
    const r = make();
    const id = await created(r);
    const seen: number[] = [];
    const off = r.subscribe(id, 0, (e) => seen.push(e.id));
    off?.();
    await r.run(id, 'a');
    expect(seen).toEqual([]);
  });

  it('times out a slow run, aborts the signal, and stays usable', async () => {
    const r = make({ timeout: 20 });
    const id = await created(r);
    gate = new Promise<void>(() => undefined);
    const result = await r.run(id, 'slow');
    expect(result).toMatchObject({ ok: false, reason: 'timeout' });
    if (!result.ok && result.reason === 'timeout') await result.settled;
    gate = undefined;
    expect((await r.run(id, 'fast')).ok).toBe(true);
  });

  it('reports failed when the runner throws', async () => {
    const r = make();
    const id = await created(r);
    expect(await r.run(id, 'boom')).toEqual({ ok: false, reason: 'failed' });
  });

  it('purgeStale deletes leftover sbx-* directories only', async () => {
    const r = make();
    await mkdir(join(base, 'sbx-old'), { recursive: true });
    await mkdir(join(base, 'other'), { recursive: true });
    await r.purgeStale();
    expect((await readdir(base)).sort()).toEqual(['other']);
  });

  it('close removes every sandbox directory', async () => {
    const r = make();
    const a = await created(r);
    await created(r);
    await r.close();
    expect(await readdir(base)).toEqual([]);
    expect(await r.run(a, 'x')).toEqual({ ok: false, reason: 'not_found' });
  });
});
