## 2026-11-18: gateway-pinning task 4.3 Checkpoint: verify and commit the gateway
- Kiro features: specs (tasks.md defined the commit groups and checkpoint steps); steering (tech.md commit rules); PreTaskExec hook (journal step).
- PBT catches: none.
- Notes: `pnpm test` and `pnpm -r typecheck` passed with no TS1294 errors, so no fix was needed. Built CLI `status` exited 1 ("crypt pending", "mail pending") and wrote no lock or `.uninvited/`.
