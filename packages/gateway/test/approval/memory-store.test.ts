import { describe, expect, it } from 'vitest';
import { createMemoryApprovalStore } from '../../src/approval/memory-store.js';
import { record, runApprovalStoreContract } from './store-contract.js';

runApprovalStoreContract('memory store', { make: (scope) => createMemoryApprovalStore(scope) });

describe('memory store specifics', () => {
  it('rejects a replayed id and keeps scopes separate', async () => {
    const a = createMemoryApprovalStore('a');
    const b = createMemoryApprovalStore('b');
    expect(await a.create(record({ scope: 'a' }), 5)).toBe('ok');
    expect(await a.create(record({ scope: 'a' }), 5)).toBe('full');
    expect(await b.list(0)).toEqual([]);
    expect(await b.decide('b', record().id, 'allow', 0)).toBe('not_found');
  });

  it('prunes expired records on create when a clock is injected', async () => {
    let t = 0;
    const s = createMemoryApprovalStore('ws', { now: () => t });
    expect(await s.create(record({ id: 'a'.repeat(32) }), 1)).toBe('ok');
    t = 3_000;
    expect(await s.create(record({ id: 'b'.repeat(32), graceUntilMs: 9_000 }), 1)).toBe('ok');
    expect((await s.list(t)).map((r) => r.id)).toEqual(['b'.repeat(32)]);
  });
});
