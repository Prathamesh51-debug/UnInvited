## 2026-11-27: human-approval task 7.1 Local end to end
- Kiro features: specs (requirements, design route table and gate algorithm fixed the expected flow: hold, lapse, allow, single-use retry, deny); hooks (PreTaskExec journal step).
- PBT catches: none (example test over the real `serve --http` and `ui` bins; no property test in this task).
- Notes: passed on the first run; no product bug found. Processes are killed as a tree (taskkill /T on Windows).
