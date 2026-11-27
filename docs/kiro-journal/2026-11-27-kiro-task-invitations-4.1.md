## 2026-11-27: kiro-task-invitations task 4.1 Update guard-write-lib.mjs and guard-write.mjs
- Kiro features: specs (requirements 7.x and the design's decide order told me where the protected and state checks go), steering (security invariant 9 and tech.md hook rules shaped the write-only message and the Node-only scripts).
- PBT catches: none (the existing write-guard property tests still pass; Properties 2 and 4 are tasks 4.4 and 4.5).
- Notes: a missing task-state file keeps the old behavior; a present but unreadable one blocks. `--spend --config` is added only for the task token.
