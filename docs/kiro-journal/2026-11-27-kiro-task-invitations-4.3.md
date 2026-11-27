## 2026-11-27: kiro-task-invitations task 4.3 Add the launchers and hook files
- Kiro features: specs (design.md listed the launcher contract and the unverified task-hook facts), hooks (existing write-guard JSON and `locateTask` set the format and fail-closed behavior), steering (tech.md spawn rules for Windows).
- PBT catches: none (example tests only for this task).
- Notes: launcher tests need a built gateway (`dist`) and skip when it lacks `--unlocated`.
- Follow-up: launcher tests now build the gateway in `beforeAll` when dist is missing or stale, so they run on a fresh CI checkout.