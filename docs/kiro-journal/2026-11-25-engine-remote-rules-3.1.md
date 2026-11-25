## 2026-11-25: engine-remote-rules task 3.1 `GatewayEvents` and audit integration
- Kiro features: specs (design.md fixed the minimal GatewayEvent shape and the audit-as-subscriber split); steering (tech.md commit and test rules).
- PBT catches: none (no property test in this task).
- Notes: list and method audit events map to `tool_list_changed` and `call_denied`, since the event kinds have no closer match.
