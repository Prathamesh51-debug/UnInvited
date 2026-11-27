## 2026-11-30: human-approval task 5.4 Local `serve` wiring
- Kiro features: spec design and requirements fixed the gate deps (file store scope 'local', file rules source, shared audit sink); the PreTaskExec hook produced this entry.
- PBT catches: none (example tests only).
- Notes: no approvals section in the config file means no gate. Tests cover in-memory and HTTP release, deny, and timeout.
