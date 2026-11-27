## 2026-11-27: kiro-task-invitations task 1.1 Implement `packages/gateway/src/task-scope.ts`
- Kiro features: the spec (requirements and design) fixed the derivation algorithm, reject reasons, and the 32-prefix cap.
- Kiro features: the testing steering supplied the hostile segment list (`..`, `%2F`, `%252e`, `\`, NUL) used in the example tests.
- PBT catches: none (properties are tasks 1.2 and 1.3).
- Notes: 28 example tests in `packages/gateway/test/task-scope.test.ts` pass; sorted order puts `/docs/` after `/apps/`, so tests expect sorted output.
