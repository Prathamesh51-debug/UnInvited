## 2026-11-22: hosted-mode task 4.1 Extract ports from local console modules
- Kiro features: spec (requirements 6.1, design "Hosted backend" port table) set the ConfigPort/LockPort/RegistryPort/KeyPort shape; the existing console tests and property tests served as the behavior-preservation check.
- PBT catches: none.
- Notes: console tests 19 files/91 tests before, 20 files/93 after (2 new in ports.test.ts); parseConfig, UpstreamPolicy, mapping patterns, buildInvitation and fingerprint checks stay in the shared modules.
