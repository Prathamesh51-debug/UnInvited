## 2026-11-27: change-watch task 3.1 Implement the bounded dispatcher
- Kiro features: specs (design.md dispatcher interface and defaults), steering (security invariants 11, 13, 18 kept the SSRF check in the hosted connector instead of the dispatcher).
- PBT catches: none (property tests are task 3.2).
- Notes: added one exported seam, `createHostedFetch` in hosted/connector.ts, sharing the connector's resolve, vet, and pin code.
