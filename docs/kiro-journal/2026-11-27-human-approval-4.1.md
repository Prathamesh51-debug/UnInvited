## 2026-11-27: human-approval task 4.1 Approval gate
- Kiro features: spec requirements, design and the gate algorithm pseudocode fixed the contracts; the stores and keyer from earlier tasks plugged in unchanged.
- PBT catches: none (no property test in this task).
- Notes: 13 example tests with a memory store and injected clock and sleep pass; a concurrent identical call that loses the grant race gets approval_timeout.