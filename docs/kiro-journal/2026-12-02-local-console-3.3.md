## 2026-12-02: local-console task 3.3 `uninvited ui` and packaging
- Kiro features: specs (requirements 1.x and 12.2 and the design's asset-shipping note fixed the flags, one stdout line and `console-ui/` location); steering (tech.md Windows spawn and CI rules, security-invariants loopback rule) shaped the bin test and the no-HOST rule.
- PBT catches: none (no property test in this task).
- Notes: Part A found the server and live view contracts already agree (the client reads `data:` lines and ignores `event: live`), so it added only an end-to-end test.
