## 2026-11-21: dashboard-visuals task 3.1 Add `BlockView`, `perBlock`, `from`, and `call` to the trace and the runner
- Specs: the design's `BlockView` shape and runner pseudocode gave the exact fields and the `perBlock.length === blocks` invariant, so no guessing about names next to the existing `blocks` count.
- Steering: `security-invariants.md` and `tech.md` shaped the hygiene test (no token, key, session ID, or timestamp in trace JSON; boolean-only assertions so key text is never printed) and the `.js`/LF conventions.
- Hooks: the PreTaskExec hook asked for this journal entry.
- PBT catches: none (no property tests in this task).
