## 2026-11-21: dashboard-visuals task 3.2 Trace fixtures, drift guard, and the event helper
- Kiro features: specs (design.md gave the fixture shapes, the pinned chain facts, and the `SandboxEvent` stream order); steering (tech.md for the CI alias rule and LF endings, security-invariants.md and Requirement 3.4 for removing fingerprint values from the trace); PreTaskExec hook (this journal step).
- PBT catches: none (no property tests in this task).
- Notes: also removed `AuditView.fingerprint` (Requirement 3.4 leak found in 3.1); the hygiene check now rejects `sha256:` in every scenario's trace JSON.
