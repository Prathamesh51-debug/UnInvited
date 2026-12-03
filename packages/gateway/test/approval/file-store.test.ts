import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFileApprovalStore, MAX_APPROVAL_FILE_BYTES } from '../../src/approval/file-store.js';
import { record, runApprovalStoreContract } from './store-contract.js';

const dirs: string[] = [];
async function tmp(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'uninvited-approvals-'));
  dirs.push(d);
  return join(d, 'approvals');
}
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true }).catch(() => {});
});

runApprovalStoreContract('file store', {
  make: async (scope) => createFileApprovalStore(scope, { dir: await tmp() }),
});

describe('file store specifics', () => {
  it('lets only one of two store instances on one directory decide', async () => {
    const dir = await tmp();
    const a = await createFileApprovalStore('ws', { dir });
    const b = await createFileApprovalStore('ws', { dir });
    expect(await a.create(record(), 5)).toBe('ok');
    expect((await b.list(0)).map((r) => r.id)).toEqual([record().id]);
    const results = await Promise.all([a.decide('ws', record().id, 'allow', 0), b.decide('ws', record().id, 'deny', 0)]);
    expect(results.filter((r) => r === 'ok')).toHaveLength(1);
    expect(results.filter((r) => r === 'already_decided')).toHaveLength(1);
    const winner = results[0] === 'ok' ? 'allow' : 'deny';
    expect(await a.decision(record().id)).toBe(winner);
    expect(await b.decision(record().id)).toBe(winner);
  });

  it('shares the queue bound and replay check across instances', async () => {
    const dir = await tmp();
    const a = await createFileApprovalStore('ws', { dir });
    const b = await createFileApprovalStore('ws', { dir });
    expect(await a.create(record({ id: 'a'.repeat(32) }), 1)).toBe('ok');
    expect(await b.create(record({ id: 'b'.repeat(32) }), 1)).toBe('full');
    expect(await b.create(record({ id: 'a'.repeat(32) }), 5)).toBe('full');
  });

  it('enforces the shared capacity for concurrent submissions', async () => {
    const dir = await tmp();
    const a = await createFileApprovalStore('ws', { dir });
    const b = await createFileApprovalStore('ws', { dir });
    const results = await Promise.all([
      a.create(record({ id: 'a'.repeat(32) }), 1),
      b.create(record({ id: 'b'.repeat(32) }), 1),
    ]);
    expect(results.sort()).toEqual(['full', 'ok']);
    expect(await a.list(0)).toHaveLength(1);
  });

  it('counts bytes rather than characters when creating or updating records', async () => {
    const s = await createFileApprovalStore('ws', { dir: await tmp() });
    const large = record({ tool: '界'.repeat(MAX_APPROVAL_FILE_BYTES / 2) });
    await expect(s.create(large, 1)).rejects.toMatchObject({ code: 'too_large' });
    await s.create(record(), 1);
    await expect(s.update(large)).rejects.toMatchObject({ code: 'too_large' });
    expect(await s.list(0)).toEqual([record()]);
  });

  it('leaves no temp files behind', async () => {
    const dir = await tmp();
    const s = await createFileApprovalStore('ws', { dir });
    await s.create(record(), 5);
    await s.update(record({ state: 'lapsed' }));
    await s.decide('ws', record().id, 'allow', 0);
    expect((await readdir(dir)).sort()).toEqual([`${record().id}.decision.json`, `${record().id}.pending.json`]);
  });

  it('throws on a corrupt decision, a corrupt record, and an oversized file', async () => {
    const dir = await tmp();
    const s = await createFileApprovalStore('ws', { dir });
    await s.create(record(), 5);
    await writeFile(join(dir, `${record().id}.decision.json`), '{"decision":"maybe"}');
    await expect(s.decision(record().id)).rejects.toMatchObject({ code: 'corrupt' });
    await writeFile(join(dir, `${record().id}.pending.json`), 'x'.repeat(MAX_APPROVAL_FILE_BYTES + 1));
    await expect(s.list(0)).rejects.toMatchObject({ code: 'too_large' });
    await writeFile(join(dir, `${record().id}.pending.json`), '{}');
    await expect(s.list(0)).rejects.toMatchObject({ code: 'corrupt' });
  });

  it('rejects ids that are not 32 hex characters on create', async () => {
    const s = await createFileApprovalStore('ws', { dir: await tmp() });
    await expect(s.create(record({ id: '../evil' }), 5)).rejects.toMatchObject({ code: 'bad_id' });
    expect(await s.decide('ws', '../evil', 'allow', 0)).toBe('not_found');
  });

  it('sweeps dead owners, expired records, orphan decisions, and temp files at startup', async () => {
    const dir = await tmp();
    const first = await createFileApprovalStore('ws', { dir });
    const live = 'a'.repeat(32);
    const dead = 'b'.repeat(32);
    const old = 'c'.repeat(32);
    await first.create(record({ id: live, ownerPid: 111, graceUntilMs: 10_000 }), 9);
    await first.create(record({ id: dead, ownerPid: 222, graceUntilMs: 10_000 }), 9);
    await first.create(record({ id: old, graceUntilMs: 500 }), 9);
    await writeFile(join(dir, `${'d'.repeat(32)}.decision.json`), '{"decision":"allow"}');
    await writeFile(join(dir, 'x.tmp'), 'junk');
    const second = await createFileApprovalStore('ws', { dir, now: () => 1_000, isAlive: (pid) => pid === 111 });
    expect((await second.list(0)).map((r) => r.id)).toEqual([live]);
    expect(await readdir(dir)).toEqual([`${live}.pending.json`]);
  });
});
