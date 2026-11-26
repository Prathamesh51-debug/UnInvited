## 2026-11-26: local-console task 3.2 Routes, live relay, access log
- Kiro features: specs (requirements 3.3, 4.1, 10.4, 13.3 and the design route table fixed the contract); steering (security invariants 12, 13 shaped the log and relay fields, testing.md the test layout).
- PBT catches: none (no property test in this task).
- Notes: routes follow the dashboard consoleApi.ts client where it differs from the design (`POST /api/invitations/:id/revoke`, `{expectedId}`, `{proposalId, commandLine}`).
