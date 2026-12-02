## 2026-12-02: response-guards task 1.8 Write property test for scanner severity classes
- Kiro features: spec design.md (Property 14 text) defined the exact character classes; property-based testing (fast-check) explored mixed invisible runs; testing steering fixed the file naming and tag comment.
- PBT catches: Property 14 found that unassigned tag-block code points (U+E0000, U+E0002-E001F) were not matched as invisible, which split a run into two findings. Shrunk counterexample: run of a medium char, U+E0000, and U+0000. Fixed by adding U+E0000-E007F to INVISIBLE_RUN_RE in packages/core/src/risk-scan.ts.
- Notes: all five risk-scan test files pass (22 tests).
