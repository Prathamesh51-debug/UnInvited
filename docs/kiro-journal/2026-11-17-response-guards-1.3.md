## 2026-11-17: response-guards task 1.3 Implement the link defuser
- Kiro features: specs (design.md and requirements 8.1-8.9 fixed the signature, replacement text, and idempotence rules); steering (tech.md conventions: erasable TS, `.js` imports, typecheck command); hooks (PreTaskExec journal step).
- PBT catches: none (property tests for this function are a later task).
- Notes: manual smoke checks found and fixed one idempotence hazard: `!` before a replacement would re-form an image, so a space is inserted.
