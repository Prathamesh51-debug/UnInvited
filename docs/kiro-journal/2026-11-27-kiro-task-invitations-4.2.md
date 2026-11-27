## 2026-11-27: kiro-task-invitations task 4.2 Implement `scripts/hooks/task-hook-lib.mjs` with `.d.mts`
- Kiro features: specs (design.md's verified/unverified fact table decided the defensive locator order); hooks (guard-write-lib.mjs set the style for a pure, built-ins-only hook library).
- PBT catches: none
- Notes: `locateTask` tolerates unknown event fields, accepts only `.kiro/specs/**/tasks.md` paths, and returns `undefined` (fail closed) on no match or several.
