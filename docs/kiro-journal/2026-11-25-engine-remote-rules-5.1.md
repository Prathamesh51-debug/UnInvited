## 2026-11-25: engine-remote-rules task 5.1 Ensure all tests pass, ask the user if questions arise.
- Kiro features: specs (tasks.md named the checkpoint commands); steering (tech.md and testing.md gave the CI settings, FC_NUM_RUNS=200 and the one-pnpm-run rule); property-based testing (the 200-run CI pass exposed a timeout the default 100 runs hid).
- PBT catches: none. Property 6 (events never carry secrets) only hit the 5 s default test timeout at FC_NUM_RUNS=200; no counterexample.
- Notes: Fixed demo-servers hygiene test (echo-http.ts needs node:http/node:net) and the Property 6 timeout. The keystore failures from task 7.1 did not reproduce (8 parallel runs, 3 full suites); added a 30 s timeout for its process-spawning cases.
