## 2026-11-17: tool-identity task 3.2 Implement `hashServerFiles` in gateway
- Kiro features: specs (design.md gave the function signature and the symlink and file-limit rules); steering (tech.md and testing.md gave the import suffix, Windows, and test-file conventions); hooks (PreTaskExec triggered this journal step).
- PBT catches: none
- Notes: the first test run failed because Windows file names are case-insensitive, so `B.js` and `b.js` collapsed into one file. I fixed the test, not the code. The symlink test skips itself here (EPERM).
