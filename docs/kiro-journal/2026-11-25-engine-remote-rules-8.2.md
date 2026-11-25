## 2026-11-25: engine-remote-rules task 8.2 `/events` SSE endpoint
- Kiro features: spec (requirements 5.6/5.7 and design section 3 fixed the endpoint shape); steering (security invariants 4, 8 and 9 set the Host/Origin, default-deny and no-secrets rules); hooks (PreTaskExec journal step).
- PBT catches: none (no property test in this task).
- Notes: /events needs a bearer invitation for tool `uninvited__events` on `/events/`, bound to the gateway session (`events-auth.ts`). Under full-suite load `test/revocation.property.test.ts` (task 7.2) timed out once at 5000 ms; it is outside this task.
