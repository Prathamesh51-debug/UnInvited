## 2026-11-27: change-watch task 12.2 Property test: tracker history correctness and bounded storage
- Kiro features: specs (design Property 5 and task 12.2 gave the exact claim and file path); property-based testing (fast-check sequences of up/same/changed/unreachable polls against both the memory and SQLite tracker stores); PreTaskExec hook (journal step).
- PBT catches: none. Property 5 passed on both stores (change row iff fingerprints differ from last stored snapshot, unreachable keeps snapshot, rows never exceed the cap).
- Notes: stub upstream is a hand-written in-process transport (no network, no DNS); test timeout set to 120 s.
