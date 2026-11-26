import { describe, expect, it } from 'vitest';
import { createMemoryWorkspaceStore } from '../../src/hosted/memory-store.js';
import { runStoreContract } from './store-contract.js';

runStoreContract('memory', (o) => createMemoryWorkspaceStore(o));

describe('memory store options', () => {
  it('rejects a non-positive auditRows', () => {
    expect(() => createMemoryWorkspaceStore({ auditRows: 0 })).toThrow(RangeError);
  });
});