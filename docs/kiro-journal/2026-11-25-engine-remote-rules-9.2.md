## 2026-11-25: engine-remote-rules task 9.2 `uninvited revoke`
- Kiro features: specs (design.md and tasks.md fixed the revoke contract and revocationDir); steering (tech.md commit and PowerShell rules); property-based testing (transport-parity property now runs argument-rule tokens on both transports).
- PBT catches: none (the parity property and events.property.test.ts passed unchanged once argument values flowed).
- Notes: Part A fixed the missing argValues in authority-check.ts first (own commit); revoke defaults to the token's last block id, no --all-blocks.
