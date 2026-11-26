## 2026-11-27: hosted-mode task 2.4 Property test: SSRF classifier and connector pinning
- Kiro features: spec design/requirements gave Property 2 and the connector's `requestImpl`/`resolver` seams; steering (testing.md, security-invariants.md) fixed the tags and no-`numRuns` rule; property-based testing (fast-check) generated reserved and public addresses in many encodings.
- PBT catches: none. All four properties passed at 100 and 2000 runs, with no counterexamples.
- Notes: the file is packages/gateway/test/hosted/ssrf.property.test.ts. No network is used; the socket target is recorded through the injected request seam.
