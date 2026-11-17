## 2026-11-17: tool-identity task 2.3 Write the property tests P2 and Property 1
- Kiro features: specs (design.md Properties 1 and 2 gave the exact statements), steering (testing.md fixed the fast-check conventions and tags), property-based testing (fast-check checks key-order invariance and field sensitivity).
- PBT catches: none.
- Notes: 5 tests pass in 2 files; typecheck exits 0. Shared helper `test/reorder.ts` shuffles object keys.
