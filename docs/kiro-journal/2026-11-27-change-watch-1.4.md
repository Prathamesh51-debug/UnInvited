## 2026-11-27: change-watch task 1.4 Implement signing and verification
- Kiro features: spec (requirements 1.3 and the design's `v1=<hex>` header format fixed the exact signing input and header shape); steering (security invariants and the `hosted/crypto.ts` constant-time style guided the comparison).
- PBT catches: none (the property test is task 1.5).
- Notes: example tests only; strict header parsing uses one anchored pattern so duplicates, other versions, non-hex, and wrong length all fail.
