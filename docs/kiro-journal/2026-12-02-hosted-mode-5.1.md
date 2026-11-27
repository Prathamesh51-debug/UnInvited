## 2026-12-02: hosted-mode task 5.1 Checkpoint: backend and store

- Kiro features: spec tasks — the checkpoint task description in tasks.md listed the exact vitest and typecheck commands to run; hooks — the PreTaskExec hook prompted this journal entry automatically.
- PBT catches: none.
- Notes: `pnpm test` revealed two failures: (1) the secret scanner's real-repo history test fired on `tls-fixture.ts` line 42 (a template literal containing `-----BEGIN` used to format in-memory certs); fixed by adding the path to `secret-scan-allow.json`. (2) `submission-docs.test.ts` required every `.kiro/specs/` subdirectory to appear in `docs/kiro-writeup.md`; added the `hosted-mode` row. Both fixes in one commit `7c675b0`. All 9 packages typecheck and pass: test-setup 15, core 81, authority 83+1 skip, spikes 5, dashboard 214, gateway 661+1 skip, demo-servers 10, scenarios 61, dashboard-server 124.
