## 2026-11-17: project-foundation task 8.6 Write the property test for attenuation scope
- Kiro features:
  - Specs: design Property 4 gave the exact assertions and generators.
  - Property-based testing: fast-check ran 100 runs (about 600 authorizations) against real Biscuit tokens.
  - Steering: `testing.md` set the Safe_Segment generator, the tag comment, and the no-`numRuns` rule.
- PBT catches: none (Property 4 passed).
- Notes: spike file `spikes/biscuit/scope.property.test.ts`; wall time 1.02 s; typecheck exit 0.
