## 2026-11-17: project-foundation task 8.3 Run the macaroon fallback only if 8.2 hit its exit criterion
- Kiro features:
  - Specs: the task text based the decision on the `Plain-Node outcome` line at the end of E2, not on memory of task 8.2, and that line read `success`. Requirement 14.5 set what to record ("not needed" and the reason, for DR-1). Tasks 8.4 and 8.5 read the outcome line at the end of E2 to set their time box, so the note went above it.
  - Steering: `tech.md` supplied the LF line-ending rule, checked after the edit (no CR bytes, one final newline).
  - Hooks: the kiro-journal `PreTaskExec` hook delivered the prompt for this entry. No core `.ts` file was saved, so test-core-on-save did not run.
- PBT catches: none (this task has no property tests).
- Notes: the macaroon fallback did not run, so nothing was installed and no spike code changed. The note is lines 440-441 of `spikes/biscuit/EVIDENCE.md`, and `Plain-Node outcome: success` is still its last line (443).
