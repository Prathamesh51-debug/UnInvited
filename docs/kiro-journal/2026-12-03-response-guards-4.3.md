## 2026-12-03: response-guards task 4.3 Wire the guards into `createGateway`
- Kiro features: specs (requirements, design, tasks) gave the call order and the fail-closed rules; steering gave the security invariants and commands.
- PBT catches: none
- Notes: only proxy.ts changed. Gateway suite had load-dependent failures (EPERM and timeouts) that passed on rerun; secret-scan history test still fails.
