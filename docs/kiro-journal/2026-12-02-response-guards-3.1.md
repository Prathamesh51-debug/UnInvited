## 2026-12-02: response-guards task 3.1 Parse the taint, secretGuard, and linkGuard sections
- Kiro features: specs (requirements 1.x, 5.x, 9.x and design Data Models gave limits and defaults); steering (tech and security-invariants rules) kept the change to config.ts.
- PBT catches: none (no property test in this task).
- Notes: only packages/gateway/src/config.ts changed. Typecheck and test/config pass (33 tests); no new tests were added in this task.
