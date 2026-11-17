## 2026-11-17: project-foundation task 8.1 Create the spikes package and read the Biscuit API
- Kiro features:
  - Specs: design C6 gave the exact spikes `package.json`, `tsconfig.json`, and `vitest.config.ts`, and a check found each file byte-identical to its code block. Its tentative `scenario.ts` listed the Biscuit calls to look up, and Requirement 12.1 set what E1 had to record.
  - Steering: `testing.md` requires identical copies of the fast-check setup file, and both copies have the same SHA-256. `tech.md` supplied the pnpm commands with `COREPACK_ENABLE_DOWNLOAD_PROMPT=0`, the exact-pin rule for Biscuit, and the LF rule. Security invariants 5 and 10 shaped E1: it marks the private key and the serialized token as never printed, and it shows that template values are bound as `{param_i}` parameters instead of being spliced into the Datalog.
  - Hooks: the kiro-journal `PreTaskExec` hook delivered the prompt for this entry. No core `.ts` file was saved, so test-core-on-save did not run.
- PBT catches: none.
- Notes: the first run of this task was cancelled near the end after a permission prompt was denied by mistake. This second run verified that run's work (Biscuit 0.6.0 exact-pinned, `pnpm --filter @uninvited/spikes typecheck` exit 0), appended the current time (minute 114 of the box) under E1's Timing note, and wrote this entry.
