## 2026-11-27: kiro-task-invitations task 1.4 Write unit tests for scope derivation
- Kiro features: the spec's requirements and design fixed the expected rejection reasons, fallback rule, and cap; steering `testing.md` set the test file conventions.
- PBT catches: none (example tests only).
- Notes: added 19 example tests to `packages/gateway/test/task-scope.test.ts` (47 pass), using verbatim gateway-pinning task excerpts, `_Packages:_` fallback, protected reasons, cap boundary, and empty-scope cases.
