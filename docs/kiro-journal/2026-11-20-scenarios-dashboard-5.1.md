## 2026-11-20: scenarios-dashboard task 5.1 Dockerfile, `.dockerignore`, deploy notes, and the CI image job
- Kiro features: specs (design.md container section gave stages, copied paths, and env vars); steering (tech.md and security-invariants.md rule 8 shaped the variables and the non-root user).
- PBT catches: none
- Notes: Docker CLI present but the daemon was not running, so the image was not built locally; only the static test (5 tests) ran.