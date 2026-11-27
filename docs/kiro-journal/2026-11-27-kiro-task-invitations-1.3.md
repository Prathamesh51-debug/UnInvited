## 2026-11-27: kiro-task-invitations task 1.3 Write property test for deterministic derivation
- Kiro features: specs (design.md Property 5 and its requirement link), property-based testing (fast-check, reused task 1.2 generators), steering (testing.md conventions).
- PBT catches: none. Property 5 held for repeated calls, CRLF vs LF, and unrelated surrounding tasks.
- Notes: test added to task-scope.property.test.ts with an explicit 60 s timeout.
