## 2026-11-25: engine-remote-rules task 9.1 `--arg`, `--arg-suffix`, `--window`, `--max-calls`, `--once` on `invite`/`narrow`/`check`
- Kiro features: specs (requirements 10.1-10.8 and the design's CLI section fixed the flag semantics and exit codes); steering (tech.md CLI conventions, security invariant on no token echo).
- PBT catches: none (no property test in this task).
- Notes: `invite` has no rule fields in `InviteSpec`, so it mints the root token and applies the rules as a first narrowing block. `check` uses the injected clock for windows, so no extra time flag was added.
