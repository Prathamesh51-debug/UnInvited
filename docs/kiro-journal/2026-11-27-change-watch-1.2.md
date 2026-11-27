## 2026-11-27: change-watch task 1.2 Implement event classification
- Kiro features: spec (design.md mapping table for `classifyEvent`) gave the exact rules; steering (tech.md) fixed the `.js` import and erasable-syntax conventions.
- PBT catches: none (no property test in this task; unit tests are task 1.3).
- Notes: approval_requested, approval_allowed, and approval_denied map to the empty set, because the design (A3) defines no approval webhook type.
