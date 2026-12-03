import { randomBytes } from 'node:crypto';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunOptions } from '@uninvited/scenarios';
import type { ScenarioTrace } from '@uninvited/scenarios/trace';

/** The real `RunOptions` from `@uninvited/scenarios` (alias kept for existing imports). */
export type RunnerOptions = RunOptions;

export type SandboxEventType = 'run_started' | 'trace' | 'audit' | 'run_finished' | 'reset';
export interface SandboxEvent {
  id: number;
  type: SandboxEventType;
  data: unknown;
}

export interface RegistryOptions {
  baseDir: string;
  maxSandboxes: number;
  ttlMs: number;
  /** Events kept per sandbox for replay (design: 500). */
  maxBuffered: number;
  /** Abort a run after this many milliseconds (design: 20 000). */
  runTimeoutMs: number;
  /** Subscribers per sandbox (design: 5). */
  maxSubscribers: number;
  now: () => number;
  newId: () => string;
  runner: (name: string, o: RunnerOptions) => Promise<ScenarioTrace>;
}

export type RunResult =
  | { ok: true; trace: ScenarioTrace }
  | { ok: false; reason: 'not_found' | 'busy' | 'failed' }
  | { ok: false; reason: 'timeout'; settled: Promise<void> };

export interface Registry {
  create(): Promise<{ ok: true; id: string } | { ok: false; reason: 'capacity' }>;
  run(id: string, name: string): Promise<RunResult>;
  subscribe(id: string, lastEventId: number, fn: (e: SandboxEvent) => void, onDrop?: () => void): (() => void) | undefined;
  reset(id: string): Promise<'ok' | 'not_found' | 'busy'>;
  sweep(): Promise<number>;
  purgeStale(): Promise<void>;
  close(): Promise<void>;
}

export const SANDBOX_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
export const SANDBOX_DIR_PREFIX = 'sbx-';

export function randomSandboxId(): string {
  return randomBytes(16).toString('base64url');
}

interface Sandbox {
  id: string;
  dir: string;
  keyDir: string;
  lastActive: number;
  running: boolean;
  preparing?: Promise<string | undefined>;
  abort?: AbortController;
  buffer: SandboxEvent[];
  nextEventId: number;
  subscribers: Map<(e: SandboxEvent) => void, (() => void) | undefined>;
}

export function createRegistry(options: RegistryOptions): Registry {
  const { baseDir, maxSandboxes, ttlMs, maxBuffered, runTimeoutMs, maxSubscribers, now, newId, runner } = options;
  const sandboxes = new Map<string, Sandbox>();
  const pending = new Set<Promise<void>>();
  let closed = false;

  const removeDir = (dir: string, preparing?: Promise<unknown>): Promise<void> => {
    const p = (preparing ?? Promise.resolve()).catch(() => undefined)
      .then(() => rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 }))
      .catch(() => undefined);
    pending.add(p);
    void p.finally(() => pending.delete(p));
    return p;
  };

  const drop = (sb: Sandbox): Promise<void> => {
    sandboxes.delete(sb.id);
    sb.abort?.abort();
    const closeStreams = [...sb.subscribers.values()];
    sb.subscribers.clear();
    for (const closeStream of closeStreams) {
      try {
        closeStream?.();
      } catch {
        // A single subscriber cannot interrupt sandbox cleanup.
      }
    }
    return removeDir(sb.dir, sb.preparing);
  };

  const expired = (sb: Sandbox): boolean => now() - sb.lastActive >= ttlMs;

  /** Shape check first, then lookup, then lazy TTL. Every miss looks the same to the caller. */
  const lookup = (id: string): Sandbox | undefined => {
    if (closed || typeof id !== 'string' || !SANDBOX_ID_PATTERN.test(id)) return undefined;
    const sb = sandboxes.get(id);
    if (sb === undefined || sb.preparing !== undefined) return undefined;
    if (!sb.running && expired(sb)) {
      void drop(sb);
      return undefined;
    }
    return sb;
  };

  const publish = (sb: Sandbox, type: SandboxEventType, data: unknown): void => {
    const e: SandboxEvent = { id: sb.nextEventId++, type, data };
    sb.buffer.push(e);
    if (sb.buffer.length > maxBuffered) sb.buffer.splice(0, sb.buffer.length - maxBuffered);
    for (const fn of [...sb.subscribers.keys()]) {
      try {
        fn(e);
      } catch {
        sb.subscribers.delete(fn);
      }
    }
  };

  const sweep = async (): Promise<number> => {
    let n = 0;
    for (const sb of [...sandboxes.values()]) {
      if (sb.preparing === undefined && !sb.running && expired(sb)) {
        void drop(sb);
        n++;
      }
    }
    await Promise.all([...pending]);
    return n;
  };

  return {
    sweep,

    async create() {
      if (closed) return { ok: false, reason: 'capacity' };
      await sweep();
      if (closed || sandboxes.size >= maxSandboxes) return { ok: false, reason: 'capacity' };
      let id = newId();
      while (sandboxes.has(id)) id = newId();
      const dir = join(baseDir, `${SANDBOX_DIR_PREFIX}${id}`);
      const keyDir = join(dir, 'keys');
      const sb: Sandbox = {
        id,
        dir,
        keyDir,
        lastActive: now(),
        running: false,
        buffer: [],
        nextEventId: 1,
        subscribers: new Map(),
      };
      const preparing = mkdir(keyDir, { recursive: true, mode: 0o700 });
      sb.preparing = preparing;
      sandboxes.set(id, sb);
      try {
        await preparing;
      } catch {
        if (sandboxes.get(id) === sb) await drop(sb);
        return { ok: false, reason: 'capacity' };
      } finally {
        delete sb.preparing;
      }
      if (closed) return { ok: false, reason: 'capacity' };
      return { ok: true, id };
    },

    async run(id, name) {
      const sb = lookup(id);
      if (sb === undefined) return { ok: false, reason: 'not_found' };
      if (sb.running) return { ok: false, reason: 'busy' };
      sb.running = true;
      sb.lastActive = now();
      const ac = new AbortController();
      sb.abort = ac;
      let releaseNow = true;
      const release = (): void => {
        sb.running = false;
        sb.abort = undefined;
        sb.lastActive = now();
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => {
          resolve('timeout');
          ac.abort();
        }, runTimeoutMs);
      });
      publish(sb, 'run_started', { scenario: name });
      try {
        const live = (): boolean => sandboxes.get(sb.id) === sb;
        const runPromise = runner(name, {
          baseDir: sb.dir,
          keyDir: sb.keyDir,
          signal: ac.signal,
          onStep: (s) => {
            if (live() && !ac.signal.aborted) publish(sb, 'trace', s);
          },
          onAudit: (agent, e) => {
            if (live() && !ac.signal.aborted) publish(sb, 'audit', { agent, event: e });
          },
        });
        runPromise.catch(() => undefined);
        const outcome = await Promise.race([runPromise, timedOut]);
        if (outcome === 'timeout') {
          if (live()) publish(sb, 'run_finished', { scenario: name, ok: false, reason: 'timeout' });
          releaseNow = false;
          return { ok: false, reason: 'timeout', settled: runPromise.then(release, release) };
        }
        if (live()) publish(sb, 'run_finished', { scenario: name, ok: true });
        return { ok: true, trace: outcome };
      } catch {
        if (sandboxes.get(sb.id) === sb) publish(sb, 'run_finished', { scenario: name, ok: false, reason: 'failed' });
        return { ok: false, reason: 'failed' };
      } finally {
        clearTimeout(timer);
        if (releaseNow) release();
      }
    },

    subscribe(id, lastEventId, fn, onDrop) {
      const sb = lookup(id);
      if (sb === undefined || sb.subscribers.size >= maxSubscribers) return undefined;
      sb.lastActive = now();
      for (const e of sb.buffer) {
        if (e.id > lastEventId) fn(e);
      }
      sb.subscribers.set(fn, onDrop);
      return () => {
        sb.subscribers.delete(fn);
      };
    },

    async reset(id) {
      const sb = lookup(id);
      if (sb === undefined) return 'not_found';
      if (sb.running) return 'busy';
      sb.running = true; // blocks runs while directories are rebuilt
      try {
        const names = await readdir(sb.dir).catch(() => [] as string[]);
        await Promise.all(
          names
            .filter((n) => n.startsWith('run-') || n === 'keys')
            .map((n) => rm(join(sb.dir, n), { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })),
        );
        await mkdir(sb.keyDir, { recursive: true, mode: 0o700 });
        sb.buffer = [];
        sb.lastActive = now();
        publish(sb, 'reset', {});
      } finally {
        sb.running = false;
      }
      return 'ok';
    },

    async purgeStale() {
      const names = await readdir(baseDir).catch(() => [] as string[]);
      const live = new Set([...sandboxes.values()].map((s) => `${SANDBOX_DIR_PREFIX}${s.id}`));
      await Promise.all(
        names
          .filter((n) => n.startsWith(SANDBOX_DIR_PREFIX) && !live.has(n))
          .map((n) => rm(join(baseDir, n), { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })),
      );
    },

    async close() {
      closed = true;
      for (const sb of [...sandboxes.values()]) void drop(sb);
      await Promise.all([...pending]);
    },
  };
}
