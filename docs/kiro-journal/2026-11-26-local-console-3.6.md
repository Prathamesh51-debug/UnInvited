## 2026-11-26: local-console task 3.6 Property test: no secret in output
- Kiro features: specs (Property 5 and requirements 13.x defined what to scan), property-based testing (fast-check sequences of API calls against a real console server and LocalBackend), steering (testing and security-invariants rules shaped tags and the events-invitation check).
- PBT catches: none. Property 5 held on the default run; the test asserts it reached token-bearing paths (created invitations, minted events invitations).
- Notes: scans responses, headers, access log, stderr and stdout for the secret, session, tokens, root key forms, canaries and the internal events invitation.
