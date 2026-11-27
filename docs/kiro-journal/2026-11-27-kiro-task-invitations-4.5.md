## 2026-11-27: kiro-task-invitations task 4.5 Write property test for guard and authority agreement
- Kiro features: spec design.md (Property 4 wording) and the existing write-guard property test gave the in-process authority pattern; property-based testing compared `decide` with a separately written reference model.
- PBT catches: none. Property 4 passed on the first run (protected paths are the stated exception: the guard always blocks them).
- Notes: covers revocation of any block, nested narrowing, and per-block call budgets across a sequence of writes.
