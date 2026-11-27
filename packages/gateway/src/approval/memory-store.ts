// In-memory ApprovalStore, one per scope (hosted workspace). Write-once decisions, bounded queue.
import type { ApprovalDecision, ApprovalStore, PendingRecord } from './types.js';

export interface MemoryApprovalStoreOptions {
  /** Clock for pruning expired records inside `create`. Without it, `create` prunes nothing. */
  now?: () => number;
}

export function createMemoryApprovalStore(scope: string, options: MemoryApprovalStoreOptions = {}): ApprovalStore {
  const records = new Map<string, PendingRecord>();
  const decisions = new Map<string, ApprovalDecision>();
  const clock = options.now;

  const drop = (id: string): void => {
    records.delete(id);
    decisions.delete(id);
  };

  return {
    scope,
    async create(r, max) {
      if (clock) {
        const t = clock();
        for (const [id, rec] of records) if (rec.graceUntilMs < t) drop(id);
      }
      if (records.has(r.id)) return 'full';
      if (records.size >= max) return 'full';
      records.set(r.id, { ...r, scope });
      return 'ok';
    },
    async list(nowMs) {
      for (const [id, rec] of records) if (rec.graceUntilMs < nowMs) drop(id);
      return [...records.values()].map((r) => ({ ...r }));
    },
    async update(r) {
      if (records.has(r.id)) records.set(r.id, { ...r, scope });
    },
    async decide(s, id, d, nowMs) {
      const rec = records.get(id);
      if (s !== scope || !rec || rec.graceUntilMs < nowMs) return 'not_found';
      if (decisions.has(id)) return 'already_decided';
      decisions.set(id, d);
      return 'ok';
    },
    async decision(id) {
      return decisions.get(id);
    },
    async remove(id) {
      drop(id);
    },
    async clear() {
      records.clear();
      decisions.clear();
    },
  };
}
