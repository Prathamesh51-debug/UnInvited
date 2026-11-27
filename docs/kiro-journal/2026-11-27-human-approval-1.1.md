## 2026-11-27: human-approval task 1.1 Types, reason codes, route table, stubs
- Kiro features: specs (requirements.md, design.md and tasks.md fixed the interfaces, the six reason codes and the route table); steering (tech.md import and typecheck rules).
- PBT catches: none (no property tests in this task).
- Notes: contracts only. `approval/types.ts`, `empty-port.ts`, `index.ts`; `ApprovalsPort` and `APPROVAL_ROUTES` live in `console/types.ts` because that file must import nothing. The `approval` audit kind is not yet accepted by the audit reader or the `/api/audit` filter (tasks 4.3 and 5.1).
