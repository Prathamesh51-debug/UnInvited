## 2026-11-25: engine-remote-rules task 4.1 `UsageStore` (memory and file)
- Kiro features: specs (tasks.md and design.md gave the `UsageStore` interface and the `writeLockAtomic` pattern to copy); steering (tech.md conventions for imports, `.js` suffixes, git commits).
- PBT catches: none (property test for this store is task 4.3).
- Notes: the `index.ts` export lines for usage-store are in the working tree but not committed, because the file also holds another task's uncommitted events export.
