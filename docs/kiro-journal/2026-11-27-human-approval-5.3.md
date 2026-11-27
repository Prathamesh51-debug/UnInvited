## 2026-11-27: human-approval task 5.3 Per-workspace gate wiring
- Kiro features: specs (design.md fixed the gate, store and hosted port contracts, so wiring needed no new decisions); steering (tech.md import and CI-resolution rules, security invariants 19 and 21).
- PBT catches: none
- Notes: closing a gateway also tears down the in-flight HTTP exchange, so the invalidate test checks the audit line (approval_unavailable) instead of the client response.
- Fix: Gateway.close() now closes the gate, then waits (max 2 s) for in-flight tools/call handlers to send their deny before closing the connection, so the client receives approval_unavailable instead of hanging.
