## 2026-12-03: kiro-task-invitations task 4.4 Write property test for guard containment
- Kiro features: specs (design.md Property 2 gave the statement and requirement links), property-based testing (fast-check over generated task texts and Windows/POSIX write paths), steering (testing.md generator and tag rules).
- PBT catches: none. Property 2 passed on the first run with both allowed and blocked outcomes exercised.
- Notes: the test uses the in-process authority as the check function, so no build is needed.
