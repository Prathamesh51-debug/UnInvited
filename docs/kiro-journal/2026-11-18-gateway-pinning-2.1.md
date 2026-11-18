## 2026-11-18: gateway-pinning task 2.1 Config loader and name mapping
- Kiro features: spec (design.md gave the config schema, limits, alias regex, splitName rule); steering (tech.md conventions); property-based testing (Property 4 on name round-trip).
- PBT catches: none.
- Notes: server paths (cwd, identityDir) stay relative as written; only lockfile and auditLog are resolved against the config directory.
