import { mkdir, rmdir } from 'node:fs/promises';

const LOCK_WAIT_MS = 2000;

/** Serialize read-modify-write operations on the same file across local processes. */
export async function withFileLock<T>(file: string, action: () => Promise<T>): Promise<T> {
  const lock = `${file}.lock`;
  const until = performance.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      await mkdir(lock, { mode: 0o700 });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (performance.now() >= until) throw new Error('file transaction is locked');
      await new Promise<void>(resolve => setTimeout(resolve, 25));
    }
  }
  try {
    return await action();
  } finally {
    await rmdir(lock);
  }
}
