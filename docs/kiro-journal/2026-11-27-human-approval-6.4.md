## 2026-11-27: human-approval task 6.4 Property 4: no widening
- Kiro features: spec (requirements 2.5, 8.1-8.3 and the design's two-pass `handleCall`) set what the property checks; property-based testing (fast-check) explored mixes of tool change, revoke, expiry and budget exhaustion before and during a hold.
- PBT catches: none. It passed at the default run count and at FC_NUM_RUNS=1000. Non-vacuity assertions confirm forwards, held-then-stale denies and never-held denies all occurred.
- Notes: the property uses a real gateway over InMemoryTransport with an injected clock and sleep. Budget exhaustion between pass 1 and pass 2 is denied on pass 2, since pass 1 does not read budgets.
