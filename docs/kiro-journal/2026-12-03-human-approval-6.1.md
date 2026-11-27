## 2026-12-03: human-approval task 6.1 Property 1: single release
- Kiro features: spec (design.md Property 1 and requirements 4.x) fixed what to assert; property-based testing (fast-check) explored interleavings of calls, racing Allow/Deny, replays, clock steps, aborts, and closes.
- PBT catches: none. Passed at default runs and at FC_NUM_RUNS=500 against the memory store and the file store (two instances on one directory).
- Notes: injected clock and manual sleep; a guard asserts that releases occurred, so the property is not vacuous.
