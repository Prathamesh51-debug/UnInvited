## 2026-12-01: local-console task 4.2 Invitations, Connect, and Usage views
- Kiro features: specs (requirements 9, 12, 13 and the design's route table fixed the views, the API methods, and the "forget on close" rule); steering (security invariants: no secrets in storage or logs; CSP-safe, no inline styles).
- PBT catches: none (example tests only; no property was assigned to this task).
- Notes: a parallel commit (9c5cfa1) already included my consoleApi.ts additions; the view commit is a2da1b4. Dashboard suite: 22 files, 191 tests pass; typecheck clean.
