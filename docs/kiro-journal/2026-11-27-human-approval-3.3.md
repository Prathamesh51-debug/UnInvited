## 2026-11-27: human-approval task 3.3 HTTP approvals client
- Kiro features: specs (design.md route table and `APPROVAL_ROUTES` fixed the paths, so the client imports them instead of retyping); steering (tech.md import and `.js` suffix conventions).
- PBT catches: none
- Notes: `createApprovalsApi` reuses `ConsoleApiError` and `HttpApiOptions` from consoleApi.ts; 8 stub-fetch tests pass, typecheck clean.
