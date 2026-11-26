## 2026-11-25: local-console task 3.1 Guard, session, limits, static
- Kiro features: spec (requirements 2 and 3, design server section) fixed the guard order and limits; steering (security invariants, testing rules) shaped the headers and loopback-only tests.
- PBT catches: none (no property test in this task).
- Notes: DELETE calls send no Content-Type, so 415 applies only to requests that carry a body. The 8-session cap is unreachable while the secret is single use.
