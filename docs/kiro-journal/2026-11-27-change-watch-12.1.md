## 2026-11-27: change-watch task 12.1 Implement `pollOnce` and field-diff computation
- Kiro features: specs (design.md `pollOnce` algorithm and Property 5 wording fixed the change/unreachable rules); steering (tech.md import paths and the hosted connector/policy facts).
- PBT catches: none (Property 5 is task 12.2).
- Notes: the store keeps only fingerprints, so field diffs use an in-memory cache of the previous definitions and are empty after a restart. `hosted/index.ts` now re-exports the tracker store, `createHostedConnector`, `diffTools` and `fingerprintTool`.
