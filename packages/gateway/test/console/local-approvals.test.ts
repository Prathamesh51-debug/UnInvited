import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFileApprovalStore } from '../../src/approval/file-store.js';
import type { PendingRecord } from '../../src/approval/types.js';
import { createLocalApprovalsPort, LOCAL_APPROVAL_SCOPE } from '../../src/console/local/approvals.js';
import { readAuditPage } from '../../src/console/local/audit.js';

let dir: string;
let configPath: string;
let approvalDir: string;
let auditLog: string;
let clock: number;

const ID = 'a'.repeat(32);
const SECRET = 'hunter2-secret-value';

function record(over: Partial<PendingRecord> = {}): PendingRecord {
  return {
    id: ID,
    scope: LOCAL_APPROVAL_SCOPE,
    alias: 'crypt',
    tool: 'read_file',
    resource: '/case/42/notes.md',
    argNames: ['path'],
    fingerprint: 'f'.repeat(64),
    argsDigest: 'd1',
    state: 'held',
    holdUntilMs: clock + 15_000,
    graceUntilMs: clock + 75_000,
    ...over,
  };
}

const port = () => createLocalApprovalsPort({ configPath, approvalDir, auditLog, now: () => clock });

beforeEach(async () => {
  clock = Date.now();
  dir = await mkdtemp(path.join(tmpdir(), 'uninvited-local-approvals-'));
  configPath = path.join(dir, 'uninvited.config.json');
  approvalDir = path.join(dir, 'approvals');
  auditLog = path.join(dir, 'audit.jsonl');
  await writeFile(configPath, JSON.stringify({ version: 1, servers: [], note: 'keep' }), 'utf8');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('local approvals port', () => {
  it('lists pending requests as views without digests or argument values', async () => {
    const store = await createFileApprovalStore(LOCAL_APPROVAL_SCOPE, { dir: approvalDir, now: () => clock });
    await store.create(record({ preview: { path: '/cas… (17)' } }), 10);
    const { pending } = await port().list();
    expect(pending).toEqual([
      {
        id: ID,
        alias: 'crypt',
        tool: 'read_file',
        resource: '/case/42/notes.md',
        argNames: ['path'],
        preview: { path: '/cas… (17)' },
        state: 'held',
        expiresInMs: 15_000,
      },
    ]);
    expect(JSON.stringify(pending)).not.toContain('argsDigest');
  });

  it('records a decision once, appends an audit line, and reports conflict and not_found', async () => {
    const store = await createFileApprovalStore(LOCAL_APPROVAL_SCOPE, { dir: approvalDir, now: () => clock });
    await store.create(record(), 10);
    const p = port();
    expect(await p.decide(ID, 'allow')).toEqual({ id: ID, decision: 'allow' });
    expect(await store.decision(ID)).toBe('allow');
    await expect(p.decide(ID, 'deny')).rejects.toMatchObject({ code: 'conflict', status: 409 });
    await expect(p.decide('b'.repeat(32), 'allow')).rejects.toMatchObject({ code: 'not_found', status: 404 });
    await expect(p.decide('not-an-id', 'allow')).rejects.toMatchObject({ code: 'not_found' });

    const rows = (await readAuditPage(auditLog)).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'approval', alias: 'crypt', tool: 'read_file' });
    const text = await readFile(auditLog, 'utf8');
    expect(text).toContain(`"approvalId":"${ID}"`);
    expect(text).toContain('"approvalState":"allowed"');
    expect(text).not.toContain(SECRET);
  });

  it('reads and writes rules through the config file, keeping other keys', async () => {
    const p = port();
    expect((await p.getSettings()).rules).toEqual([]);
    const saved = await p.setSettings({
      rules: [{ tool: 'crypt/*', resourcePrefix: '/case/', preview: true }],
      holdMs: 5000,
      graceMs: 10_000,
      maxPending: 5,
    });
    expect(await p.getSettings()).toEqual(saved);
    expect(JSON.parse(await readFile(configPath, 'utf8'))).toMatchObject({ note: 'keep', approvals: { holdMs: 5000 } });
  });

  it('rejects invalid settings and an unreadable config with closed codes', async () => {
    const p = port();
    await expect(p.setSettings({ rules: [{ tool: 'bad' }], holdMs: 5000, graceMs: 10_000, maxPending: 5 })).rejects.toMatchObject({
      code: 'invalid_input',
    });
    await writeFile(configPath, '{ not json', 'utf8');
    await expect(p.getSettings()).rejects.toMatchObject({ code: 'config_invalid' });
    await expect(p.setSettings({ rules: [], holdMs: 5000, graceMs: 10_000, maxPending: 5 })).rejects.toMatchObject({
      code: 'config_invalid',
    });
  });
});
