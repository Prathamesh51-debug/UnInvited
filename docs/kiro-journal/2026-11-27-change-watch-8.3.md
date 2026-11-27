## 2026-11-27: change-watch task 8.3 Write unit tests for markdown rendering and `GITHUB_STEP_SUMMARY`
- Kiro features: specs (requirements, design and tasks fixed the scope: markdown tables, summary append, reason-code-only output).
- PBT catches: none.
- Notes: added 7 tests to test/cli-diff-ci.test.ts (12 pass). No markdown table injection found, so cli.ts is unchanged. Unrelated typecheck error in src/proxy.ts (`inflight`) left alone.
