## 2026-11-26: local-console task 2.4 Audit history, live source, and connect entries
- Kiro features: spec (requirements 9 and 10, design LocalBackend modules) set the bounded 1 MiB read, the internal events invitation, and placeholder-only entries; steering `tech.md` and `security-invariants.md` gave the import paths and invariants 11 to 13.
- PBT catches: none (this task has example tests only).
- Notes: an example test caught a paging bug: when `limit` cut the window, `nextCursor` skipped the unread older lines in it; fixed by returning the exact byte offset of the oldest unread line.
