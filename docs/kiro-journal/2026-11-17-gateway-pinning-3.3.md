## 2026-11-17: gateway-pinning task 3.3 `list_changed` handling and every deny path
- Kiro features: specs (design.md Dirty_Flag/refresh section and the `tools/call` sequence defined the behavior); steering (tech.md and security-invariants.md for default deny and no stdout).
- PBT catches: none (example tests only in this task).
- Notes: the new tests exposed that an unconnected server (identity mismatch, corrupt lock) was denied as `upstream_unavailable`; fixed in `proxy.ts` to report `identity_mismatch` or `lock_invalid`.
