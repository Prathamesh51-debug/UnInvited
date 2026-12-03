import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { withFileLock } from './file-lock.js';

export interface UsageStore {
  /** Atomically increments and returns the new count; never exceeds Number.MAX_SAFE_INTEGER. */
  increment(revocationId: string): Promise<number>;
  /** Gives back one count (floor 0). Used to undo an increment when a call is denied after it. */
  release(revocationId: string): Promise<void>;
  /** Read-only: the current count, 0 when nothing was recorded. Never writes. */
  peek(revocationId: string): Promise<number>;
  /** Test and CLI support only. */
  reset(revocationId: string): Promise<void>;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Serializes async operations per key within this process. */
function createKeyedQueue() {
  const tails = new Map<string, Promise<unknown>>();
  return function run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = tails.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => {});
    tails.set(key, tail);
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return next;
  };
}

function bump(n: number): number {
  return n >= Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER : n + 1;
}

export function createMemoryUsageStore(): UsageStore {
  const counts = new Map<string, number>();
  return {
    increment(id) {
      const next = bump(counts.get(id) ?? 0);
      counts.set(id, next);
      return Promise.resolve(next);
    },
    release(id) {
      const n = counts.get(id) ?? 0;
      if (n > 1) counts.set(id, n - 1);
      else counts.delete(id);
      return Promise.resolve();
    },
    peek(id) {
      return Promise.resolve(counts.get(id) ?? 0);
    },
    reset(id) {
      counts.delete(id);
      return Promise.resolve();
    },
  };
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

function fileFor(dir: string, id: string): string {
  if (!SAFE_ID.test(id)) throw new Error('invalid revocation id');
  return join(dir, `${id}.json`);
}

async function readCount(path: string): Promise<number> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw e;
  }
  const parsed: unknown = JSON.parse(text);
  const count = (parsed as { count?: unknown } | null)?.count;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw new Error('corrupt usage file');
  }
  return count;
}

async function writeCountAtomic(path: string, count: number): Promise<void> {
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const fh = await open(tmp, 'wx', 0o600);
    try {
      await fh.writeFile(JSON.stringify({ count }), 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmp, path);
        return;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (attempt < 3 && (code === 'EPERM' || code === 'EBUSY')) {
          await sleep(50);
          continue;
        }
        throw e;
      }
    }
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

export function createFileUsageStore(dir: string): UsageStore {
  const run = createKeyedQueue();
  const update = <T>(id: string, action: (file: string) => Promise<T>): Promise<T> => run(id, async () => {
    const file = fileFor(dir, id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    return withFileLock(file, () => action(file));
  });
  return {
    increment(id) {
      return update(id, async (path) => {
        const next = bump(await readCount(path));
        await writeCountAtomic(path, next);
        return next;
      });
    },
    release(id) {
      return update(id, async (path) => {
        const n = await readCount(path);
        if (n > 0) await writeCountAtomic(path, n - 1);
      });
    },
    peek(id) {
      return run(id, () => readCount(fileFor(dir, id)));
    },
    reset(id) {
      return update(id, (path) => rm(path, { force: true }));
    },
  };
}
