## 2026-11-27: human-approval task 6.3 Property 3: workspace isolation
- Kiro features: specs (design Property 3 and the route table fixed the checks), property-based testing (fast-check command-style scenarios over 2-3 workspaces with interleaved holds, decisions, forged keys, guessed ids, cross-workspace invitations).
- PBT catches: none. The hosted routes passed; a deliberately shared approvals store is detected by the same check.
- Notes: the app router in apps/dashboard-server is not importable from the gateway package, so the test serves the real hosted console route table, key check, `createMcpHandler` and `gateways.approvals(id)` on 127.0.0.1.
