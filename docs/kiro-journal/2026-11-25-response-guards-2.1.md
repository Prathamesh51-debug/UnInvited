## 2026-11-25: response-guards task 2.1 Implement the pin helper
- Kiro features: specs (requirements 10 and 11, design `pin-defaults.ts` and Properties 19 and 20) fixed the signatures and rules; steering (`tech.md`) set ESM, `.js` imports, and erasable syntax.
- PBT catches: none (no property tests in this task).
- Notes: Added `packages/gateway/src/pin-defaults.ts`; `pnpm --filter @uninvited/gateway typecheck` passes. The `suggestion` is `<pkg>@<exact version>` with the real package name filled in.
