import { randomBytes } from 'node:crypto';
import { open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, basename, join } from 'node:path';
import * as z from 'zod/v4';
import { fingerprintTool } from '@uninvited/core';
import type { Fingerprint, ToolDefinition } from '@uninvited/core';

export type PinState = 'pending' | 'approved' | 'quarantined';
export interface IdentityPin {
  state: PinState;
  id?: string;
  seen?: string;
  approvedAt?: string;
}
export interface ToolPin {
  state: PinState;
  fingerprint?: Fingerprint;
  definition?: ToolDefinition;
  seen?: Fingerprint;
  approvedAt?: string;
}
export interface LockFile {
  version: 1;
  servers: Record<string, { identity: IdentityPin; tools: Record<string, ToolPin> }>;
}

export class LockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LockError';
  }
}

const HASH = /^sha256:[0-9a-f]{64}$/;
const hashSchema = z.string().regex(HASH);
const stateSchema = z.enum(['pending', 'approved', 'quarantined']);
const definitionSchema = z.custom<ToolDefinition>(
  (v) => typeof v === 'object' && v !== null && !Array.isArray(v) && typeof (v as { name?: unknown }).name === 'string' && 'inputSchema' in v,
  'invalid tool definition',
);

const identitySchema = z
  .object({ state: stateSchema, id: hashSchema.optional(), seen: hashSchema.optional(), approvedAt: z.string().optional() })
  .strict()
  .superRefine((p, ctx) => {
    const bad = (m: string) => ctx.addIssue({ code: 'custom', message: m });
    if (p.state === 'approved' && (p.id === undefined || p.seen !== undefined)) bad('approved identity needs id and no seen');
    if (p.state === 'quarantined' && (p.id === undefined || p.seen === undefined)) bad('quarantined identity needs id and seen');
    if (p.state === 'pending' && (p.id !== undefined || p.approvedAt !== undefined)) bad('pending identity has no id or approvedAt');
  });

const toolSchema = z
  .object({
    state: stateSchema,
    fingerprint: hashSchema.optional(),
    definition: definitionSchema.optional(),
    seen: hashSchema.optional(),
    approvedAt: z.string().optional(),
  })
  .strict()
  .superRefine((p, ctx) => {
    const bad = (m: string) => ctx.addIssue({ code: 'custom', message: m });
    if (p.state === 'pending') {
      if (p.seen === undefined) bad('pending tool needs seen');
      if (p.fingerprint !== undefined || p.definition !== undefined || p.approvedAt !== undefined) bad('pending tool has only seen');
      return;
    }
    if (p.fingerprint === undefined || p.definition === undefined) {
      bad(`${p.state} tool needs fingerprint and definition`);
      return;
    }
    if (p.state === 'approved' && p.seen !== undefined) bad('approved tool has no seen');
    if (p.state === 'quarantined' && p.seen === undefined) bad('quarantined tool needs seen');
    let actual: string | undefined;
    try {
      actual = fingerprintTool(p.definition);
    } catch {
      actual = undefined;
    }
    if (actual !== p.fingerprint) bad('fingerprint does not match definition');
  });

const lockSchema = z
  .object({
    version: z.literal(1),
    servers: z.record(
      z.string(),
      z.object({ identity: identitySchema, tools: z.record(z.string(), toolSchema) }).strict(),
    ),
  })
  .strict();

export function parseLock(text: string): LockFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new LockError('lockfile is not valid JSON');
  }
  const r = lockSchema.safeParse(raw);
  if (!r.success) {
    const i = r.error.issues[0];
    throw new LockError(`lockfile is invalid at ${i?.path.join('.') || '(root)'}: ${i?.message ?? 'unknown'}`);
  }
  return r.data as LockFile;
}

function stringify(value: unknown, indent: string): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const inner = indent + '  ';
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return `[\n${value.map((v) => inner + stringify(v, inner)).join(',\n')}\n${indent}]`;
  }
  const keys = Object.keys(value).filter((k) => (value as Record<string, unknown>)[k] !== undefined).sort();
  if (keys.length === 0) return '{}';
  const parts = keys.map((k) => `${inner}${JSON.stringify(k)}: ${stringify((value as Record<string, unknown>)[k], inner)}`);
  return `{\n${parts.join(',\n')}\n${indent}}`;
}

export function serializeLock(lock: LockFile): string {
  return stringify(lock, '') + '\n';
}

export async function readLock(path: string): Promise<LockFile> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, servers: {} };
    throw new LockError(`cannot read lockfile: ${(e as NodeJS.ErrnoException).code ?? 'error'}`);
  }
  return parseLock(text);
}

export interface WriteDeps {
  rename?: (from: string, to: string) => Promise<void>;
  retryDelayMs?: number;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function writeLockAtomic(path: string, lock: LockFile, deps: WriteDeps = {}): Promise<void> {
  const doRename = deps.rename ?? rename;
  const delay = deps.retryDelayMs ?? 50;
  const tmp = join(dirname(path), `${basename(path)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    const fh = await open(tmp, 'w');
    try {
      await fh.writeFile(serializeLock(lock), 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    for (let attempt = 0; ; attempt++) {
      try {
        await doRename(tmp, path);
        return;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (attempt < 3 && (code === 'EPERM' || code === 'EBUSY')) {
          await sleep(delay);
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
