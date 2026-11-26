## 2026-11-26: local-console task 2.1 Servers and config editing
- Kiro features: the local-console spec (requirements, design, task list) fixed the module scope, error codes, and the stdio confirm flow.
- PBT catches: none (no property test in this task).
- Notes: ErrorCode has no not-found or invalid-config code, so those cases use policy_denied with status 404, 409 or 400.
