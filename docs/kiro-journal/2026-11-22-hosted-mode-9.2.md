## 2026-11-22: hosted-mode task 9.2 Smoke script and workflow
- Kiro features: specs (tasks.md and the hosted routes from 6.4 fixed the endpoints and flow); property-based testing (a fast-check property over allow/deny verdicts checks the hosted call lines and that no key or token is printed).
- PBT catches: none by the product code. The property exposed a test-design flaw: the denied-call step was skipped after an allowed-call failure, so the two call steps now run independently.
- Notes: the smoke runs the hosted flow only when /api/hosted/status says hosted, and the workspace it creates is removed by the idle sweep. smoke.yml needed no change.
