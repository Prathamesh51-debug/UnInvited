## 2026-11-22: kiro-integration task 2.3 Tests for the guard
- Kiro features: specs (design.md Properties 1 to 3 mapped directly to tests), steering (testing.md hostile-segment list and tag format), property-based testing (fast-check over narrowing chains and hostile paths against the in-process authority).
- PBT catches: none.
- Notes: one example test failed first because `undefined` triggered the `ev` helper's default cwd; fixed the test (passed `null`).
