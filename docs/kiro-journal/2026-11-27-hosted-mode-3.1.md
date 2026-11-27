## 2026-11-27: hosted-mode task 3.1 Hosted connector with DNS pinning
- Kiro features: specs (design.md connector pseudocode and seams), steering (security invariants 10-12, testing conventions), hooks (PreTaskExec journal step).
- PBT catches: none (no property test in this task).
- Notes: Node 24 global fetch cannot pin without the `undici` package (`require('undici')` fails MODULE_NOT_FOUND), so the connector uses node:https with a fixed lookup and servername; tests use an in-memory self-signed cert on 127.0.0.1.