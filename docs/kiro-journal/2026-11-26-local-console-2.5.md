## 2026-11-26: local-console task 2.5 Compose `createLocalBackend`
- Kiro features: spec (requirements, design, tasks) fixed the module split and the `ConsoleBackend` contract; steering (`security-invariants.md`, `tech.md`) kept root keys and token text inside the invitation service and set the commit rules.
- Kiro features: the parallel-task wave let two gaps found by tasks 2.1 to 2.3 be fixed first, in their own commits (precise error codes, identity id on `ServerView`).
- PBT catches: none (no property test in this task).
- Notes: the console cannot edit the `resources` map, so a server added in the console needs a hand-edited `resources` entry before the gateway allows any call. The integration test does that step by hand.
