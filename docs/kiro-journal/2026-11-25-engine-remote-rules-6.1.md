## 2026-11-25: engine-remote-rules task 6.1 Extend authority.ts with ArgConstraint, window, maxCalls/once, argValues
- Kiro features: spec (requirements/design/tasks) fixed the rule semantics and file ownership; steering (DR-1, invariant 10) required template-parameter binding and the ed25519/ guard.
- PBT catches: none (property tests are task 6.2).
- Notes: window tests first failed because the test invitation expired before the probe time (test bug, fixed).
