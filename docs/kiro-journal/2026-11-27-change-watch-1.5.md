## 2026-11-27: change-watch task 1.5 Property test: signature verification
- Kiro features: spec (design.md Property 1 gave the exact statement and tag); property-based testing (fast-check found a header-text acceptance the unit examples would not).
- PBT catches: Property 1 "rejects any single-character change to the header text" failed. Shrunk counterexample: secret [62], body [86,83,150], ts 653135339, window 0; header `v1=ced6ca...` with the character at index 4 (`e`) replaced by `E` is still accepted, because `SIGNATURE_PATTERN` allows `[0-9a-fA-F]` and hex decoding ignores case.
- Notes: that test is left failing on purpose, per instruction not to weaken it. The other 8 tests pass. Source fix (lowercase-only pattern, or relax the property) needs a decision.
