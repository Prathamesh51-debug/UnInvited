## 2026-11-17: project-foundation task 6.2 Write `.kiro/hooks/test-core-on-save.json`
- Kiro features:
  - Specs: design C5 gave the exact hook JSON and the matcher notes, so the file was copied, and the check compared it byte for byte with that JSON block.
  - Steering: the Windows rules in `tech.md` (LF line endings, path regexes that accept both separators, `node` hook commands) matched the file and its matcher.
  - Hooks: this task added the `PostFileSave` hook that runs `node scripts/hooks/run-core-tests.mjs` when a `.ts` file under `packages/core` is saved, and the kiro-journal `PreTaskExec` hook delivered the prompt for this entry.
- PBT catches: none.
- Notes: a throwaway check piped to `node --input-type=module` passed 21 of 21 checks, including the decoded matcher `packages[\\/]core[\\/].*\.ts$` and all 9 task paths; task 7 checks that the hook fires.
