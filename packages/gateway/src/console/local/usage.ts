/** LocalBackend usage: stored counts of every registered budgeted block, read with `UsageStore.peek`. */
import type { UsageStore } from '../../usage-store.js';
import { ConsoleError } from '../types.js';
import type { UsageRow } from '../types.js';
import type { RegisteredBudget } from './invitations.js';

export interface UsageReaderOptions {
  budgets: () => Promise<RegisteredBudget[]>;
  store: UsageStore;
}

export function createUsageReader(opts: UsageReaderOptions): () => Promise<UsageRow[]> {
  return async () => {
    const budgets = await opts.budgets();
    const rows: UsageRow[] = [];
    for (const b of budgets) {
      let used: number;
      try {
        used = await opts.store.peek(b.revocationId);
      } catch {
        throw new ConsoleError('usage_unreadable', 500);
      }
      rows.push({ invitationId: b.invitationId, revocationId: b.revocationId, used, maxCalls: b.maxCalls });
    }
    return rows;
  };
}
