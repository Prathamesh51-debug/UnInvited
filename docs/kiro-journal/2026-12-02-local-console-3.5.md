## 2026-12-02: local-console task 3.5 Property test: Host and Origin filter
- Kiro features: spec (design.md Property 2 defined the accepted set and the 403/no-backend-call rule); property-based testing (fast-check over hosts in many encodings, foreign origins, with and without a session).
- PBT catches: none. Two early failures were test-side: HTTP strips whitespace from header values (counterexample Origin " http://127.0.0.1:P"), and the Node client replaces an empty Host (counterexample Host ""). The wire-level generators now exclude both; the pure-guard tests still cover them.
- Notes: passed at 100, 300, and 500 runs; typecheck clean.
