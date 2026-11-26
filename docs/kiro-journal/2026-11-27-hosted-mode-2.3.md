## 2026-11-27: hosted-mode task 2.3 Property test: workspace isolation
- Kiro features: spec design.md Property 1 and store-contract.ts gave the operations and expected semantics; property-based testing (fast-check model runs) compared both stores to a per-workspace model.
- PBT catches: Property 1 on sqlite, shrunk to ids ["a\u0000",""] + create + uInc: node:sqlite truncates TEXT at NUL, so id "a\u0000" is stored and found as "a" (aliasing another workspace's id). Same truncation hits values (keyHash tag "a\u0000b" stored as "a"). Memory store passes.
- Notes: NUL cases sit in a separate it.fails test (sqlite only) so CI stays green; fix is to reject NUL in sqlite-store ids and strings, then drop .fails. Without NUL both stores pass.
