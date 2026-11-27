## 2026-11-27: hosted-mode task 7.1 Checkpoint: hosted gateway and server
- Kiro features: specs (design.md and requirements 5.4 settled that a changeling flip is an identity mismatch with sticky quarantine, so the contract test was corrected rather than the server).
- Kiro features: steering (tech.md CI-resolution rule drove the new tsconfig paths and Vitest aliases for the contract test).
- Kiro features: property-based testing (Property 5's coverage check exposed a generator that could produce no allowed calls).
- PBT catches: Property 5 (hosted gateway denies whatever authority denies): an unlucky seed in a full `pnpm test` run gave `coverage.allowed === 0`; fixed with an allow-leaning scenario branch. No product bug.
- Notes: typecheck was already clean (the 6.5 test had been fixed before this task); the new contract test drives hostedApi, consoleApi and liveApi against the real hosted dashboard-server and found no route mismatch.
