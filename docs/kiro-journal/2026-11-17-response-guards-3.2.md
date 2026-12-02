## 2026-11-17: response-guards task 3.2 Add the new reason codes to every list
- Kiro features: specs (tasks.md named the files and requirements 12.1, 12.3, 12.4); steering (tech.md and testing.md gave the commands); hooks (PreTaskExec journal step).
- PBT catches: none.
- Notes: only `ReasonCode` in `decision.ts` is a real list; audit, events, console types, and webhooks use that type, and `labels.ts` has no code list, so a label test entry covers it.
