## 2026-11-25: engine-remote-rules task 7.1 Query declared budgets and enforce usage and revocation in authority-check.ts
- Kiro features: specs (design fixed the two-check model and fail-closed stance); steering (security-invariants and tech.md set Datalog and import rules); the user's security override replaced last-block budget counting with per-block counters.
- PBT catches: none (example tests only; 6.2 and 7.2 cover properties).
- Notes: Verified at runtime: Biscuit revocation ids are 128 hex chars (strings), one per block incl. the authority block; 9.2 must validate bare ids as ^[0-9a-f]{128}$, not 64. Config key is now revocationDir (default .uninvited, file revoked.txt).
