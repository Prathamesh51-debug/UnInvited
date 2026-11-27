## 2026-11-27: hosted-mode task 6.3 Property test: hosted gateway denies whatever authority denies
- Kiro features: spec design.md (Property 5 wording and requirement links), testing steering (hostile path generators, Property tag and title rules), property-based testing (fast-check over a real gateway behind createMcpHandler).
- PBT catches: none. The first generators produced no allowed calls, so the test now asserts both outcomes occur; it passes at 100 and 500 runs.
- Notes: oracle is authority.authorize plus revocation, budget, and store-failure rules; the upstream spy counts handler calls, so "denied" means nothing reached the stub.
