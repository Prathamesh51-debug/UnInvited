## 2026-11-27: human-approval task 5.2 Hosted approvals port
- Kiro features: specs (design.md fixed the port, route errors and storage rule, so the port matched the console contract on the first pass); steering (security invariants 19 and 21 shaped the per-workspace scope and the memory-only requests).
- PBT catches: none (example tests only; isolation property is task 6.3).
- Notes: backend.ts now keeps `approvals` when it rewrites the stored config, which would otherwise have dropped the rules. `pnpm typecheck` shows two errors in gate.ts (task 4.1, another task).
