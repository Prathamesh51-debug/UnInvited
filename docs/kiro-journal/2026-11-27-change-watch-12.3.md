## 2026-11-27: change-watch task 12.3 Wire the scheduler into hosted-mode startup
- Kiro features: specs (tasks.md and design gave the file ownership and the hosted-only, non-empty-list rule); steering (tech.md import paths and commit rules).
- PBT catches: none.
- Notes: Added `tracker/start.ts` (unref'd first-poll timer plus interval, idempotent stop) and wired it into `main.ts` with the SQLite tracker store on the DATA_DIR database.
