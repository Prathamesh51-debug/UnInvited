## 2026-11-22: change-watch task 11.1 Tracker config loader
- Kiro features: specs (requirements 3.1, 3.2, 3.7 and design A6/A7 fixed the operator-only, empty-by-default, policy-checked list); steering (security invariants 11 and 18 shaped the error messages that never echo URLs).
- PBT catches: none (example tests only; this task has no property).
- Notes: exported `createHostedPolicy` from `@uninvited/gateway/hosted` so the loader can call `parseUrl`.
