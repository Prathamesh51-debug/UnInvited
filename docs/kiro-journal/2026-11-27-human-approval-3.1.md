## 2026-11-27: human-approval task 3.1 Pending approvals view
- Kiro features: spec route table and `ApprovalsApi` interface plus the fake from task 1.1 let the view be built and tested with no server; steering (tech.md, security-invariants.md) set the no-inline-style and no-argument-values rules.
- PBT catches: none (example tests and axe at 375 and 1280 px only).
- Notes: view takes `refreshSignal` and `pollMs` props; wiring into the shell is task 3.4.
