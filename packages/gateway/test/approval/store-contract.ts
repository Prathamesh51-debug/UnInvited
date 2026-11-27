// Shared ApprovalStore contract suite. Each store test file calls runApprovalStoreContract with a factory.
// Not named *.test.ts, so Vitest does not run it by itself.
import { describe, expect, it } from 'vitest';
import type { ApprovalStore, PendingRecord } from '../../src/approval/types.js';

export interface StoreFixture {
  make(scope: string): Promise<ApprovalStore> | ApprovalStore;
  /** Optional cleanup after each case. */
  dispose?(): Promise<void> | void;
}

export function record(over: Partial<PendingRecord> = {}): PendingRecord {
  return {
    id: '0123456789abcdef0123456789abcdef',
    scope: 'ws',
    alias: 'crypt',
    tool: 'read_file',
    argNames: ['path'],
    fingerprint: 'sha256:fp',
    argsDigest: 'digest',
    state: 'held',
    holdUntilMs: 1_000,
    graceUntilMs: 2_000,
    ...over,
  };
}

export function runApprovalStoreContract(name: string, fixture: StoreFixture): void {
  describe(`${name} satisfies the ApprovalStore contract`, () => {
    const fresh = async (scope = 'ws'): Promise<ApprovalStore> => fixture.make(scope);

    it('creates, lists and removes a record', async () => {
      const s = await fresh();
      expect(await s.create(record(), 5)).toBe('ok');
      expect((await s.list(0)).map((r) => r.id)).toEqual([record().id]);
      await s.remove(record().id);
      expect(await s.list(0)).toEqual([]);
      await fixture.dispose?.();
    });

    it('answers full when held plus lapsed records equal the maximum', async () => {
      const s = await fresh();
      expect(await s.create(record({ id: 'a'.repeat(32) }), 1)).toBe('ok');
      expect(await s.create(record({ id: 'b'.repeat(32) }), 1)).toBe('full');
      expect((await s.list(0)).length).toBe(1);
      await fixture.dispose?.();
    });

    it('writes a decision once and keeps the first', async () => {
      const s = await fresh();
      await s.create(record(), 5);
      expect(await s.decision(record().id)).toBeUndefined();
      expect(await s.decide('ws', record().id, 'allow', 0)).toBe('ok');
      expect(await s.decide('ws', record().id, 'deny', 0)).toBe('already_decided');
      expect(await s.decision(record().id)).toBe('allow');
      await fixture.dispose?.();
    });

    it('answers not_found for an unknown id, another scope, and an expired record', async () => {
      const s = await fresh();
      await s.create(record({ graceUntilMs: 2_000 }), 5);
      expect(await s.decide('ws', 'f'.repeat(32), 'allow', 0)).toBe('not_found');
      expect(await s.decide('other', record().id, 'allow', 0)).toBe('not_found');
      expect(await s.decision(record().id)).toBeUndefined();
      expect(await s.decide('ws', record().id, 'allow', 2_001)).toBe('not_found');
      await fixture.dispose?.();
    });

    it('updates a record in place', async () => {
      const s = await fresh();
      await s.create(record(), 5);
      await s.update(record({ state: 'lapsed' }));
      expect((await s.list(0))[0]?.state).toBe('lapsed');
      await fixture.dispose?.();
    });

    it('clear removes every record and decision', async () => {
      const s = await fresh();
      await s.create(record(), 5);
      await s.decide('ws', record().id, 'allow', 0);
      await s.clear();
      expect(await s.list(0)).toEqual([]);
      expect(await s.decision(record().id)).toBeUndefined();
      await fixture.dispose?.();
    });
  });
}
