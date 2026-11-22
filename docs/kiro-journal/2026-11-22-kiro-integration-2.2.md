## 2026-11-22: kiro-integration task 2.2 Launcher and hook file
- Kiro features: specs (design.md gave the exact launcher steps and hook JSON), steering (tech.md Windows rules for spawn without a shell, security-invariants 9), hooks (PreToolUse hook file format).
- PBT catches: none
- Notes: the proof command `< NUL` is invalid in PowerShell; ran it through `cmd /c`. Exit 2 with a block reason confirmed.
