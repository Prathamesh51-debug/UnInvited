## 2026-11-25: engine-remote-rules task 4.3 Property test: call budgets admit at most the declared maximum
- Kiro features: spec (design Property 3 and its requirement links defined the property); property-based testing (fast-check asyncProperty over memory and file stores); steering (testing.md tag and FC_NUM_RUNS rules).
- PBT catches: none. The first file-store run timed out at the 5 s default (fsync per increment), so the test got a 120 s timeout; the property was not changed.
- Notes: Tested with temp directories removed after each run.
