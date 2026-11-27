## 2026-11-27: human-approval task 7.2 Hosted end to end
- Kiro features: specs (tasks.md named the test file, proof command and requirements 7.1, 7.2, 9.2, 9.3); the existing hosted-contract test showed how to run the real hosted client modules against the real server.
- PBT catches: none (example test only).
- Notes: needed a `console-types` alias in the dashboard-server vitest config and tsconfig, and the test is excluded from that package's tsc because the dashboard client modules use extensionless imports. No product bug found.
