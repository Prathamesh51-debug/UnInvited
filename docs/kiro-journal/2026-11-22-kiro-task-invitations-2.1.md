## 2026-11-22: kiro-task-invitations task 2.1 Add `check --spend`
- Kiro features: the spec's requirements 8.1-8.4 and design section on `check --spend` fixed the exit codes and output; the existing per-block budget code was reused so the CLI and the gateway share one spend path.
- PBT catches: none (example tests only for this task).
- Notes: `spendBudgets` returns ok, exhausted, or error so the CLI can exit 1 or 3; `spend` stays as the gateway wrapper.
