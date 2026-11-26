## 2026-11-27: submission-prep task 5.1 Write `apps/dashboard-server/test/submission-docs.test.ts`
- Kiro features: the spec's requirements 8.1 to 8.3 and design set the checks (README, write-up, social draft, video sum); the steering `testing.md` set test file and import conventions.
- PBT catches: none (example tests only).
- Notes: the first run failed because the README script check read the prose "pnpm 10.34.9" as a script; the check now skips version-like words. 7 tests pass and typecheck is clean.
