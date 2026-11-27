## 2026-12-03: change-watch task 2.2 Property test: payloads never carry secret-shaped data
- Kiro features: spec design.md (Property 3) fixed the property and its requirements link; property-based testing (fast-check) generated hostile alias/tool/reason strings and injected canary fields; steering (testing.md) set tags and the no-numRuns rule.
- PBT catches: none. Property 3 passed on the existing buildPayload and serializeForFormat in generic, Slack and Discord formats.
- Notes: canaries are injected at runtime as extra event fields, since the GatewayEvent type cannot carry them.
