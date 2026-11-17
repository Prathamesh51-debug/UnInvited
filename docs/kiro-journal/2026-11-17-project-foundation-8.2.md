## 2026-11-17: project-foundation task 8.2 Implement the Biscuit scenario and CLI, and check the Node flag
- Kiro features:
  - Specs: design C6 gave the `scenario.ts` and `cli.ts` sketches, and its expected-outcome table gave the six checks, which all passed. Design E6 and risk R11 had already named the fix for the timeout that run 1 hit (`authorizeWithLimits` with a larger budget). E1 from task 8.1 supplied the real API, the thrown-object shape, and the `AuthorizerBuilder` typing trap, so the first version passed typecheck.
  - Steering: `tech.md` supplied the `.ts` import suffix for spikes, erasable syntax only, the PowerShell environment syntax, and the `(base)` rule for evidence. Security invariant 10 (bare `${value}` parameters) and invariant 5 (no keys or tokens in output) shaped `scenario.ts` and `cli.ts`.
  - Hooks: the kiro-journal `PreTaskExec` hook delivered the prompt for this entry. No core `.ts` file was saved, so test-core-on-save did not run.
- PBT catches: none (this task has no property tests; Property 4 is task 8.6).
- Notes: the first unflagged `pnpm spike` exited 1 because the cold first authorization (about 22 ms) exceeded the 20 ms default (`RunLimit` timeout). With a 1 s `max_time_micro` budget it printed ALLOW and DENY and exited 0, 19 minutes after the box restart, so no Node flag was needed (E2).
