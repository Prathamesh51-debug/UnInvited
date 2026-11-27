## 2026-12-03: human-approval task 3.4 Wire into the local and hosted shells
- Kiro features: spec (requirements, design, route table) fixed the `ApprovalsApi` contract and the `/api` and `/api/ws` bases, so the shells needed only wiring; the shared fake from task 1.1 served the shell tests.
- PBT catches: none
- Notes: Approvals tab shows only when an approvals api is passed; the shell opens its own live stream to bump `refreshSignal` on `approval_` events, and the view's 2-second poll is the fallback.
