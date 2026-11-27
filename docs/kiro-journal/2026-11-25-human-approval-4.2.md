## 2026-11-25: human-approval task 4.2 Gate stage in `decideCall` and two-pass `handleCall`
- Kiro features: spec (requirements, design, tasks) fixed the gate order, the two-pass flow and the contracts, so a stub gate was enough to test it.
- Kiro features: steering (tech, testing, security invariants) set the import paths, test layout and default-deny rules.
- PBT catches: none (the property tests for this spec are tasks 6.x).
- Notes: the MCP SDK handler context has `ctx.mcpReq.signal` (`ServerContext`, mcp-BCJHyo7l.d.mts line 2183), and a test shows it aborts when the agent closes, so no `onclose` fallback.
