## 2026-11-27: kiro-task-invitations task 1.2 Write property test for derived scope bounds
- Kiro features: spec design.md gave Property 1 and its bounds; testing steering gave the hostile-segment list; property-based testing (fast-check) explored generated task texts; PreTaskExec hook prompted this entry.
- PBT catches: none (Property 1 passed at 100 and 1000 runs; the test also asserts that accepted and rejected paths both occur, so it is not vacuous).
- Notes: test file is packages/gateway/test/task-scope.property.test.ts.
