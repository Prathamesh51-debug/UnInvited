## 2026-11-27: human-approval task 6.2 Property 2: no Allow, no forward
- Kiro features: specs (requirements 2.2, 4.5, 5.x, 6.1 and the design's reason table fixed the expected codes); property-based testing (fast-check over a real createGateway with a spy upstream on InMemoryTransport, injected clock and sleep).
- PBT catches: none. Deny, timeout, queue full, abort, rules unreadable, store create/decision errors, and gate close all denied with the expected reason; the upstream was never called.
- Notes: abort is checked on the audit line, since the client's own call rejects locally.
