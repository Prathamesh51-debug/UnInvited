## 2026-11-27: hosted-mode task 4.3 Property test: hosted invitations equal local and only narrow
- Kiro features: spec design.md gave the property number (Property 4) and wording; testing steering gave the hostile-path generator list and tag rules; property-based testing (fast-check) drove generated specs, narrowing chains and calls.
- PBT catches: none. 100 runs and 1000 runs both passed; hosted and local decisions (verdict and reason) matched on every generated call, and no child allowed a call its ancestors denied.
- Notes: the tasks.md text says Property 4 (the draft said 5). Compares decisions, never token bytes; refusals must carry the same closed error code.
