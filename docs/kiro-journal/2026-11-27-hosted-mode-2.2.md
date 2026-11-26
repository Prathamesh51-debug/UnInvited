## 2026-11-27: hosted-mode task 2.2 SQLite implementation and shared contract tests
- Kiro features: spec (requirements, design, tasks) fixed the `WorkspaceStore` contract, so one shared suite (`store-contract.ts`) runs unchanged against the memory store, SQLite `:memory:`, and SQLite on a temp file.
- Kiro features: steering (`tech.md`, `testing.md`) gave the ESM/`.js`-suffix, Windows, and vitest conventions.
- Runtime check: `node:sqlite` on Node 24.11.1 loads without flags; stdout is empty, stderr has one `ExperimentalWarning: SQLite is an experimental feature` line (SQLite 3.50.4).
- PBT catches: none (property tests for the store are task 2.3).
- Notes: a store left open blocked temp-dir cleanup on Windows (EPERM); the test now closes every store.
