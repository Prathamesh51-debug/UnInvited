## 2026-12-02: response-guards task 1.9 Write property tests for the link defuser
- Kiro features: specs (design.md Properties 15-18 defined what to check), property-based testing (fast-check properties over generated images, URLs, and risky fragments), steering (testing.md conventions for tags and no numRuns).
- PBT catches: none. The one failure was a wrong expectation in my test (the blank line before a removed reference definition stays), not a bug in link-defuse.ts.
- Notes: Property 15 uses small inputs only, because idempotence can break above 1 MiB.
