## 2026-11-25: engine-remote-rules task 7.2 Property test: revocation is permanent and total
- Kiro features: specs (design.md Property 4 and tasks.md gave the property and the 7.1 contract); property-based testing (fast-check generated random narrowing chains, revoked block positions, and memory/file stores).
- PBT catches: none.
- Notes: Covers revoking any block id, all descendants denied, siblings of a revoked child allowed, persistence across fresh file-store instances, and store read error denying as authority_error.
