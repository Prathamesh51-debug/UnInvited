## 2026-11-27: hosted-mode task 6.5 Property test: no secret in any hosted response or log
- Kiro features: spec design.md gave Property 6 and its allowed exceptions; the local console secrets property test was the pattern; property-based testing (fast-check) drove generated request sequences against the real hosted server.
- PBT catches: none. No leak found in the warm-up run or the generated runs (workspace keys, root keys, master and subkeys, invitation tokens, literal header values).
- Notes: DNS and the pinned HTTPS request are mocked so nothing leaves the machine; the test fails if any secret class was never produced.
