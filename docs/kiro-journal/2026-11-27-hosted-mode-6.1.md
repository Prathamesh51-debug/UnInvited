## 2026-11-27: hosted-mode task 6.1 Extract `createMcpHandler` from `startHttpServe`
- Kiro features: specs (tasks.md and design pinned the handler's check order and the `lockStore` option); steering (security invariant 8 on Host/Origin checks) guided the review.
- PBT catches: none.
- Notes: review removed duplicate Host/Origin checks from `startHttpServe` (`/mcp` now goes straight to the handler); `proxy.ts` `lockStore` kept because the spec requires it. Gateway suite: 1 unrelated failure (secret-scan finds pem-marker in earlier journal and allow-list files).
