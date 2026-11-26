## 2026-12-01: local-console task 2.3 Invitations, registry, and usage
- Kiro features: specs (requirements and design fixed the registry/token-file split and error codes); steering (security invariants on key and token handling, testing conventions).
- PBT catches: none (this task has no property test; Property 3 is task 2.6).
- Notes: tokens.json uses the key store's approach (0600, or an icacls ACL on Windows) via a local helper, because the authority package does not export its helper.
