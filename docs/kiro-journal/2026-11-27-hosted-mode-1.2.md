## 2026-11-27: hosted-mode task 1.2 SSRF classifier and hosted upstream policy
- Kiro features: specs (requirements, design and tasks fixed the reserved ranges, ports 443/8443 and the `testOnlyAllowAddress` seam); steering (security invariants 5 and 11, testing conventions for explicit vitest imports and `.js` suffixes).
- PBT catches: none (Property 2 belongs to task 2.4; this task has example tests only).
- Notes: the one failing test on the first run was a wrong test expectation (`2001:2::1` is inside 2001::/23); the classifier was correct.
