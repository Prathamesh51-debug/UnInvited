## 2026-11-27: change-watch task 11.2 Tracker history store
- Kiro features: spec (design A8 and Property 5) fixed the operator-level, non-workspace-scoped table shape and the cap behavior.
- Kiro features: property-based testing (fast-check) checks the row cap and last-snapshot rule on both memory and SQLite stores.
- PBT catches: none.
- Notes: schema v1 to v2 migration adds tables only; tested by downgrading a real database to v1 and reopening it.
