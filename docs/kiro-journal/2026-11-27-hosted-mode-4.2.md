## 2026-11-27: hosted-mode task 4.2 `createHostedBackend`
- Kiro features: spec (requirements, design, tasks) fixed the ports, quotas and error codes; steering (security-invariants, tech) set the no-secret and import rules; the 4.1 ports let the local console modules run unchanged over the workspace store.
- PBT catches: none (no property test in this task).
- Notes: `serverIdentity` in core rejects non-http(s) URLs, so the demo is stored under `https://demo.uninvited.invalid/crypt-files` (`DEMO_SERVER_URL`), not `uninvited-demo://crypt-files`; the demo is injected as `HostedDemo`, task 3.2's module is not wired yet.
