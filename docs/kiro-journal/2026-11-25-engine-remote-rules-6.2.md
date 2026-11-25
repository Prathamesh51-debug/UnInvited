## 2026-11-25: engine-remote-rules task 6.2 Property tests: narrowing never widens, argument normalization
- Kiro features: specs (task text and Properties 1 and 2 defined the scope), steering (testing.md tags and generator rules), property-based testing (fast-check chains over tools, prefixes, arg constraints, windows, expiry).
- PBT catches: none. At FC_NUM_RUNS=1000 two tests hit Vitest's 5 s default timeout (slow Biscuit calls, not failures); 100 and 200 runs pass.
- Notes: header lists what is not covered (homoglyphs, NFC/NFD, non-ASCII case folding, bidi/format chars, budgets).
