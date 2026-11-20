## 2026-11-17: scenarios-dashboard task 3.3 HTTP app, SSE, static files, logging, and entry point
- Kiro features: specs (design.md fixed the pipeline order, status codes, and SSE framing); steering (security-invariants rule 8 and tech.md conventions); hooks (PreTaskExec journal step).
- PBT catches: none (no property tests in this task).
- Notes: registry.ts now uses the real `RunOptions`, and its `audit` event data is `{ agent, event }` to match apps/dashboard/src/api.ts. api.ts is unchanged.
