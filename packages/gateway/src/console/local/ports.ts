// Ports the local console modules read and write through. The defaults here are the file-based
// adapters LocalBackend has always used. A hosted backend supplies its own adapters.
//
// Ports move bytes and nothing else. Validation (parseConfig, UpstreamPolicy, resource-mapping
// patterns, buildInvitation, fingerprint comparison) stays in servers.ts, tools.ts and
// invitations.ts, so every adapter goes through it.
import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { loadOrCreateRootKey, loadRootPublicKey } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import { readLock, writeLockAtomic } from '../../lockfile.js';
import type { LockFile } from '../../lockfile.js';

/** Raw gateway config text. The module parses and validates it; the port stores it. */
export interface ConfigPort {
  /** Directory relative paths in the config resolve against. */
  readonly baseDir: string;
  /** Throws if the config cannot be read. */
  read(): Promise<string>;
  /** Stores text the module has already validated with `parseConfig`. */
  write(text: string): Promise<void>;
  /** Runs `fn` after every earlier `exclusive` call on the same config has finished. */
  exclusive<T>(fn: () => Promise<T>): Promise<T>;
}

/** The pin store. `lockfile` is the path the parsed config names; other adapters may ignore it. */
export interface LockPort {
  read(lockfile: string): Promise<LockFile>;
  write(lockfile: string, lock: LockFile): Promise<void>;
  /** Runs `fn` after every earlier `exclusive` call has finished. */
  exclusive<T>(fn: () => Promise<T>): Promise<T>;
}

/** Invitation registry (metadata, never token text) and the optional kept-token file. */
export interface RegistryPort {
  /** Registry JSON text, or undefined when none exists yet. Throws on a read failure. */
  readRegistry(): Promise<string | undefined>;
  writeRegistry(text: string): Promise<void>;
  /** Kept-token JSON text, or undefined when none exists yet. */
  readTokens(): Promise<string | undefined>;
  /** Must keep the text readable by the current user only. */
  writeTokens(text: string): Promise<void>;
}

export type RootPrivateKey = Awaited<ReturnType<typeof loadOrCreateRootKey>>['privateKey'];
export type RootPublicKey = Awaited<ReturnType<typeof loadRootPublicKey>>;

export interface KeyPort {
  /** The root private key. Callers keep it in a local variable and never return or log it. */
  privateKey(): Promise<RootPrivateKey>;
  publicKey(): Promise<RootPublicKey>;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** One queue per key, shared by every adapter instance in this process. */
const queues = new Map<string, Promise<unknown>>();

export function withMutex<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return run;
}

/** Writes `text` to a temp file next to `file`, syncs it, and renames it over `file`. */
export async function writeTextAtomic(file: string, text: string, doRename: (a: string, b: string) => Promise<void> = rename): Promise<void> {
  const tmp = path.join(path.dirname(file), `${path.basename(file)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    const fh = await open(tmp, 'w');
    try {
      await fh.writeFile(text, 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    for (let attempt = 0; ; attempt++) {
      try {
        await doRename(tmp, file);
        return;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (attempt < 3 && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
          await sleep(50 * (attempt + 1));
          continue;
        }
        throw e;
      }
    }
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw e;
  }
}

export function createFileConfigPort(opts: { configPath: string; rename?: (from: string, to: string) => Promise<void> }): ConfigPort {
  const configPath = path.resolve(opts.configPath);
  return {
    baseDir: path.dirname(configPath),
    read: () => readFile(configPath, 'utf8'),
    write: (text) => writeTextAtomic(configPath, text, opts.rename),
    exclusive: (fn) => withMutex(configPath, fn),
  };
}

export function createFileLockPort(): LockPort {
  // One process-wide queue: two approvals cannot overwrite each other's read-modify-write.
  return {
    read: (lockfile) => readLock(lockfile),
    write: (lockfile, lock) => writeLockAtomic(lockfile, lock),
    exclusive: (fn) => withMutex('lock', fn),
  };
}

export function createFileKeyPort(authority: Authority, keyDir: string): KeyPort {
  return {
    privateKey: async () => (await loadOrCreateRootKey(authority.biscuit, keyDir)).privateKey,
    publicKey: () => loadRootPublicKey(authority.biscuit, keyDir),
  };
}

/** Writes `file` atomically. With `restrict`, the temp file is limited to the current user before any byte is written. */
export type FileWriter = (file: string, text: string, ownerOnly: boolean) => Promise<void>;

export function createFileRegistryPort(opts: { registryDir: string; writeFile: FileWriter; registryFile: string; tokensFile: string }): RegistryPort {
  const registryFile = path.join(opts.registryDir, opts.registryFile);
  const tokensFile = path.join(opts.registryDir, opts.tokensFile);
  async function readOptional(file: string): Promise<string | undefined> {
    try {
      return await readFile(file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
  }
  return {
    readRegistry: () => readOptional(registryFile),
    readTokens: () => readOptional(tokensFile),
    async writeRegistry(text) {
      await mkdir(opts.registryDir, { recursive: true, mode: 0o700 });
      await opts.writeFile(registryFile, text, false);
    },
    async writeTokens(text) {
      await mkdir(opts.registryDir, { recursive: true, mode: 0o700 });
      await opts.writeFile(tokensFile, text, true);
    },
  };
}
