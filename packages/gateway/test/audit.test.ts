import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildAuditDiff, createArgsDigester, createFileAuditSink } from '../src/audit.js';
import type { AuditEvent } from '../src/audit.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'uninvited-audit-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const ev = (n: number): AuditEvent => ({ v: 1, ts: `t${n}`, kind: 'call', reasons: ['ok'], verdict: 'ALLOW' });

describe('file audit sink', () => {
  it('writes one valid JSON line per event and creates the directory', async () => {
    const file = path.join(dir, 'nested', 'audit.jsonl');
    const sink = createFileAuditSink(file);
    await sink.write(ev(1));
    await sink.write(ev(2));
    const lines = (await readFile(file, 'utf8')).split('\n');
    expect(lines.pop()).toBe('');
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => (JSON.parse(l) as AuditEvent).ts)).toEqual(['t1', 't2']);
  });

  it('reports a write failure to stderr and does not throw', async () => {
    const blocker = path.join(dir, 'blocker');
    await writeFile(blocker, 'x');
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await expect(createFileAuditSink(path.join(blocker, 'a.jsonl')).write(ev(1))).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('args digester', () => {
  it('is stable within one digester, differs across two, and is 16 hex chars', () => {
    const a = createArgsDigester();
    const b = createArgsDigester();
    const args = { path: '/case/42/a.md' };
    expect(a(args)).toBe(a({ path: '/case/42/a.md' }));
    expect(a(args)).toMatch(/^[0-9a-f]{16}$/);
    expect(a(args)).not.toBe(b(args));
  });

  it('returns unhashable for arguments that cannot be canonicalized', () => {
    expect(createArgsDigester()({ n: Number.NaN })).toBe('unhashable');
  });
});

describe('buildAuditDiff', () => {
  it('cuts values to 200 characters', () => {
    const [d] = buildAuditDiff([{ field: 'description', before: 'a'.repeat(500), after: 'short' }]);
    expect(d?.before).toHaveLength(200);
    expect(d?.after).toBe('"short"');
  });
});
describe('authority audit field', () => {
  it('writes verdict, reason, and blocks, and never token text', async () => {
    const marker = 'TOKEN-MARKER-9f3a';
    const file = path.join(dir, 'a.jsonl');
    const args = { token: marker };
    const e: AuditEvent = {
      v: 1,
      ts: 't',
      kind: 'call',
      verdict: 'DENY',
      reasons: ['authority_denied'],
      argsDigest: createArgsDigester()(args),
      authority: { verdict: 'DENY', reason: 'authority_denied', blocks: 1 },
    };
    await createFileAuditSink(file).write(e);
    const text = await readFile(file, 'utf8');
    expect((JSON.parse(text) as AuditEvent).authority).toEqual({ verdict: 'DENY', reason: 'authority_denied', blocks: 1 });
    expect(text).not.toContain(marker);
  });
});
