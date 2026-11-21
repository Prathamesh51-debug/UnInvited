## 2026-11-21: container-runtime-fix task 5 Final checkpoint
- Kiro features: specs (tasks.md named the checkpoint commands); steering (tech.md commands, commit-by-path rule, no push); hooks (PreTaskExec journal step).
- PBT catches: none.
- Notes: first `pnpm test` failed 64 dashboard tests (`React.act is not a function`) because `NODE_ENV=production` was left in the shell; removing it gave all suites green.
