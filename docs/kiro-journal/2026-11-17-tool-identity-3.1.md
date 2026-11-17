## 2026-11-17: tool-identity task 3.1 Implement `serverIdentity` in core with tests
- Kiro features: specs (design.md fixed the input types, reason codes, and npx rules); property-based testing (Properties 3 and 4 with fast-check); steering (tech.md and testing.md conventions).
- PBT catches: none.
- Notes: the design has no reason code for a non-npx command, so it returns `npx_package_missing`.
