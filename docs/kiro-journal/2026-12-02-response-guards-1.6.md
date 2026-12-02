## 2026-12-02: response-guards task 1.6 Write property tests for the secret detector
- Kiro features: specs (design.md Properties 6 and 7 gave the exact claims to test), steering (testing.md fixed the file names, tag comments, and no-numRuns rule), property-based testing (fast-check generators for each secret class, nesting depth, and hostile inputs).
- PBT catches: none. Properties 6 and 7 passed on the first run, and `secret-scan.ts` needed no change.
- Notes: Property 6's no-leak check ignores the `rule` field, because rule names such as `github_token` share the 6-character substring "github" with `github_pat_` secrets.
