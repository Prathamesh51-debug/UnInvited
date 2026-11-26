## 2026-11-27: hosted-mode task 3.2 In-process demo upstream
- Kiro features: spec design.md (demo upstream section) fixed the port split, because demo-servers depends on gateway; steering `tech.md` gave the MCP import paths and CI alias rule.
- PBT catches: none (example tests only for this task).
- Notes: `DemoUpstream` port and `DEMO_UPSTREAM_URL` live in gateway `hosted/demo.ts`; implementation in `apps/dashboard-server/src/hosted/demo.ts`.
