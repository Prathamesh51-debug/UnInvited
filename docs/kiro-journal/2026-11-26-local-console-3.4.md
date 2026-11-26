## 2026-11-26: local-console task 3.4 Property test: no session, no success
- Kiro features: spec design.md (Property 1 wording) set the assertions; property-based testing (fast-check) iterates the real route table with a spy backend; steering testing rules set tags and no numRuns.
- PBT catches: none in the code. First run failed on my test model: non-/api paths such as `//api` are static (404), not 401; counterexample `["GET",{"path":"//api"},"Bearer ","[]"]`. Fixed the test expectation, not the property.
- Notes: Property 1 holds across 100 runs; no code defects found.
