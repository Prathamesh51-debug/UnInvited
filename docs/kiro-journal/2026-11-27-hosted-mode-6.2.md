## 2026-11-27: hosted-mode task 6.2 `WorkspaceGateways` cache
- Kiro features: the hosted-mode spec (design.md session-binding and cache rules) set the exact behavior; security-invariants steering (14, store error denies) shaped the store-failure test.
- PBT catches: none (example tests only; Property 5 is task 6.3).
- Notes: the first rebuild test over-counted upstream connections and was loosened to compare open/closed state.
