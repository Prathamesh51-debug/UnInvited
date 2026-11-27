## 2026-11-27: change-watch task 8.2 Property test: `diff --ci` exit code correctness
- Kiro features: spec design.md (Property 4 wording and the runDiffCi algorithm) defined the exit-code model; property-based testing (fast-check asyncProperty over in-process MCP servers) checked it.
- PBT catches: none (Property 4 passed; lockfile bytes unchanged after every run).
- Notes: scenarios generate approved and live tool sets (names and descriptions), never-approved, identity-changed, and unreachable variants.
