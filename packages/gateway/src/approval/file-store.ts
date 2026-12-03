// File-backed ApprovalStore shared by the `serve` and `ui` processes through an owner-only directory.
// <id>.pending.json holds the record; <id>.decision.json is created exclusively (hard link of a temp file),
// so two processes cannot both decide. State that cannot be read or parsed throws, and the caller denies.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, link, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { withFileLock } from '../file-lock.js';
import type { ApprovalDecision, ApprovalStore, PendingRecord } from './types.js';

export type FileApprovalStoreErrorCode = 'acl' | 'corrupt' | 'too_large' | 'bad_id';

/** Messages never contain record content. */
export class FileApprovalStoreError extends Error {
  readonly code: FileApprovalStoreErrorCode;
  constructor(code: FileApprovalStoreErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'FileApprovalStoreError';
    this.code = code;
  }
}

/** Largest file the store will read. Records hold names, a short preview, and numbers. */
export const MAX_APPROVAL_FILE_BYTES = 16 * 1024;

export interface FileApprovalStoreOptions {
  dir: string;
  /** Clock for the startup sweep. Default `Date.now`. */
  now?: () => number;
  /** Liveness check for `ownerPid` in the startup sweep. Default signals the pid with 0. */
  isAlive?: (pid: number) => boolean;
}

const ID_RE = /^[0-9a-f]{32}$/;
const PENDING = '.pending.json';
const DECISION = '.decision.json';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

/** Same approach as the key store: 0700 on POSIX, an ACL limited to the current user on Windows. Files inherit it. */
async function restrictDir(dir: string): Promise<void> {
  try {
    if (process.platform === 'win32') {
      const user = (await run('whoami', [])).trim();
      if (user === '') throw new Error('empty user');
      await run('icacls', [dir, '/inheritance:r', '/grant:r', `${user}:(OI)(CI)F`]);
    } else {
      await chmod(dir, 0o700);
    }
  } catch (cause) {
    throw new FileApprovalStoreError('acl', 'could not restrict the approvals directory to the current user', { cause });
  }
}

function defaultIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function checkId(id: string): void {
  if (!ID_RE.test(id)) throw new FileApprovalStoreError('bad_id', 'approval id must be 32 lowercase hex characters');
}

const isEnoent = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'ENOENT';

async function readBounded(path: string): Promise<string | undefined> {
  try {
    const s = await stat(path);
    if (s.size > MAX_APPROVAL_FILE_BYTES) throw new FileApprovalStoreError('too_large', 'approval file is too large');
    return await readFile(path, 'utf8');
  } catch (e) {
    if (isEnoent(e)) return undefined;
    throw e;
  }
}

function parseRecord(text: string): PendingRecord {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (cause) {
    throw new FileApprovalStoreError('corrupt', 'approval record is not valid JSON', { cause });
  }
  const r = v as Partial<PendingRecord> | null;
  const ok =
    r !== null &&
    typeof r === 'object' &&
    typeof r.id === 'string' &&
    ID_RE.test(r.id) &&
    typeof r.scope === 'string' &&
    typeof r.alias === 'string' &&
    typeof r.tool === 'string' &&
    Array.isArray(r.argNames) &&
    typeof r.fingerprint === 'string' &&
    typeof r.argsDigest === 'string' &&
    (r.state === 'held' || r.state === 'lapsed') &&
    typeof r.holdUntilMs === 'number' &&
    typeof r.graceUntilMs === 'number';
  if (!ok) throw new FileApprovalStoreError('corrupt', 'approval record has the wrong shape');
  return r as PendingRecord;
}

function parseDecision(text: string): ApprovalDecision {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (cause) {
    throw new FileApprovalStoreError('corrupt', 'approval decision is not valid JSON', { cause });
  }
  const d = (v as { decision?: unknown } | null)?.decision;
  if (d !== 'allow' && d !== 'deny') throw new FileApprovalStoreError('corrupt', 'approval decision has the wrong shape');
  return d;
}

export async function createFileApprovalStore(scope: string, options: FileApprovalStoreOptions): Promise<ApprovalStore> {
  const dir = options.dir;
  const isAlive = options.isAlive ?? defaultIsAlive;
  const lock = join(dir, '.approval-store');
  const mutate = <T>(fn: () => Promise<T>): Promise<T> => withFileLock(lock, fn);
  const pendingPath = (id: string): string => join(dir, `${id}${PENDING}`);
  const decisionPath = (id: string): string => join(dir, `${id}${DECISION}`);

  async function writeTmp(text: string): Promise<string> {
    const tmp = join(dir, `${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
    const fh = await open(tmp, 'wx', 0o600);
    try {
      try {
        await fh.writeFile(text, 'utf8');
        await fh.sync();
      } finally {
        await fh.close();
      }
      return tmp;
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => {});
      throw error;
    }
  }

  /** Exclusive create: the content appears whole or not at all. Returns false when the file exists. */
  async function createExclusive(file: string, text: string): Promise<boolean> {
    const tmp = await writeTmp(text);
    try {
      await link(tmp, file);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw e;
    } finally {
      await rm(tmp, { force: true }).catch(() => {});
    }
  }

  async function replaceAtomic(file: string, text: string): Promise<void> {
    const tmp = await writeTmp(text);
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          await rename(tmp, file);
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

  async function names(): Promise<string[]> {
    return readdir(dir);
  }

  async function dropFiles(id: string): Promise<void> {
    await rm(pendingPath(id), { force: true });
    await rm(decisionPath(id), { force: true });
  }

  async function readRecord(id: string): Promise<PendingRecord | undefined> {
    const text = await readBounded(pendingPath(id));
    return text === undefined ? undefined : parseRecord(text);
  }

  // Create and lock down the directory before any record is written.
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await restrictDir(dir);

  // Startup sweep: records of dead owners or past grace, orphan decisions, and stray temp files.
  await mutate(async () => {
    const startNow = (options.now ?? Date.now)();
    const present = await names();
    const pendingIds = new Set<string>();
    for (const n of present) if (n.endsWith(PENDING)) pendingIds.add(n.slice(0, -PENDING.length));
    for (const n of present) {
      if (n.endsWith('.tmp')) {
        await rm(join(dir, n), { force: true }).catch(() => {});
      } else if (n.endsWith(DECISION)) {
        const id = n.slice(0, -DECISION.length);
        if (!pendingIds.has(id)) await rm(join(dir, n), { force: true }).catch(() => {});
      } else if (n.endsWith(PENDING)) {
        const id = n.slice(0, -PENDING.length);
        let rec: PendingRecord | undefined;
        try {
          rec = await readRecord(id);
        } catch {
          rec = undefined; // unreadable record: nothing can be decided on it, remove it
        }
        const dead = rec === undefined || rec.graceUntilMs < startNow || (rec.ownerPid !== undefined && !isAlive(rec.ownerPid));
        if (dead) await dropFiles(id).catch(() => {});
      }
    }
  });

  return {
    scope,
    async create(r, max) {
      checkId(r.id);
      return mutate(async () => {
        const count = (await names()).filter((n) => n.endsWith(PENDING)).length;
        if (count >= max) return 'full';
        const text = JSON.stringify({ ...r, scope });
        if (Buffer.byteLength(text) > MAX_APPROVAL_FILE_BYTES) throw new FileApprovalStoreError('too_large', 'approval record is too large');
        return (await createExclusive(pendingPath(r.id), text)) ? 'ok' : 'full';
      });
    },
    async list(nowMs) {
      return mutate(async () => {
        const out: PendingRecord[] = [];
        for (const n of await names()) {
          if (!n.endsWith(PENDING)) continue;
          const id = n.slice(0, -PENDING.length);
          const rec = await readRecord(id);
          if (rec === undefined) continue; // removed between readdir and read
          if (rec.graceUntilMs < nowMs) await dropFiles(id).catch(() => {});
          else out.push(rec);
        }
        return out;
      });
    },
    async update(r) {
      checkId(r.id);
      await mutate(async () => {
        if ((await readRecord(r.id)) === undefined) return;
        const text = JSON.stringify({ ...r, scope });
        if (Buffer.byteLength(text) > MAX_APPROVAL_FILE_BYTES) throw new FileApprovalStoreError('too_large', 'approval record is too large');
        await replaceAtomic(pendingPath(r.id), text);
      });
    },
    async decide(s, id, d, nowMs) {
      if (s !== scope || !ID_RE.test(id)) return 'not_found';
      return mutate(async () => {
        const rec = await readRecord(id);
        if (rec === undefined || rec.scope !== scope || rec.graceUntilMs < nowMs) return 'not_found';
        return (await createExclusive(decisionPath(id), JSON.stringify({ decision: d }))) ? 'ok' : 'already_decided';
      });
    },
    async decision(id) {
      if (!ID_RE.test(id)) return undefined;
      const text = await readBounded(decisionPath(id));
      return text === undefined ? undefined : parseDecision(text);
    },
    async remove(id) {
      checkId(id);
      await mutate(() => dropFiles(id));
    },
    async clear() {
      await mutate(async () => {
        for (const n of await names()) {
          if (n.endsWith(PENDING) || n.endsWith(DECISION) || n.endsWith('.tmp')) await rm(join(dir, n), { force: true });
        }
      });
    },
  };
}
