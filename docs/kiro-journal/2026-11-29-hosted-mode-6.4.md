## 2026-11-29: hosted-mode task 6.4 Dashboard-server hosted routes
- Kiro features: spec (requirements, design, tasks) fixed the route layout, env variables and limits; the existing console route table and `createMcpHandler` were mounted per workspace instead of copied; steering invariants (13, 14, 17) shaped the no-secret responses and logs.
- PBT catches: none (no property test in this task).
- Notes: tests run over real HTTP on 127.0.0.1 with the memory store and in-process demo, including allowed and denied `/mcp/:id` calls through the MCP client.
