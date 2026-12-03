import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Durable record of revoked invitation ids (a token's last-block revocation id). */
export interface RevocationStore {
  revoke(revocationId: string): Promise<void>;
  /** Rejects when the answer cannot be determined; callers must then deny (fail closed). */
  isRevoked(revocationId: string): Promise<boolean>;
}

export const REVOCATION_FILE_NAME = 'revoked.txt';

// An id is one token with no whitespace or control characters, so it cannot split a line in the file.
const ID = /^[^\s\p{Cc}]+$/u;

function checkId(id: string): void {
  if (!ID.test(id)) throw new TypeError('invalid revocation id');
}

export function createMemoryRevocationStore(): RevocationStore {
  const revoked = new Set<string>();
  return {
    revoke(id) {
      try {
        checkId(id);
      } catch (e) {
        return Promise.reject(e);
      }
      revoked.add(id);
      return Promise.resolve();
    },
    isRevoked(id) {
      return Promise.resolve(revoked.has(id));
    },
  };
}

/**
 * Append-only file `<dir>/revoked.txt`, one id per line. The set is rebuilt from the file on every
 * `isRevoked`, so a revocation written by another process (the CLI) takes effect at once. A missing
 * file is empty; any other read error rejects.
 */
export function createFileRevocationStore(dir: string): RevocationStore {
  const path = join(dir, REVOCATION_FILE_NAME);

  async function load(): Promise<Set<string>> {
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return new Set();
      throw e;
    }
    return new Set(text.split(/\r?\n/).filter((l) => l !== ''));
  }

  return {
    async revoke(id) {
      checkId(id);
      await mkdir(dir, { recursive: true });
      await appendFile(path, `${id}\n`, 'utf8');
    },
    async isRevoked(id) {
      return (await load()).has(id);
    },
  };
}
