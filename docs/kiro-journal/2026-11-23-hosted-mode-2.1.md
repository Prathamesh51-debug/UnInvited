## 2026-11-23: hosted-mode task 2.1 Store interfaces and in-memory implementation
- Kiro features: specs (requirements and design fixed the scoped-handle `WorkspaceStore` shape and the audit/cap rules); steering (`security-invariants.md` 14: a store error denies, so a deleted workspace's handle rejects).
- PBT catches: none (no property test in this task).
- Notes: unit tests only; the shared contract suite for both stores is task 2.2.
