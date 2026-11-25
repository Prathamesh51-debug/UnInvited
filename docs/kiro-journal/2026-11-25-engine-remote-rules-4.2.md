## 2026-11-25: engine-remote-rules task 4.2 `RevocationStore` (memory and file)
- Kiro features: specs (requirements 9.5 and the design's store interface and fail-closed rules set the shape); steering (testing.md and tech.md conventions for imports and running only my own test file).
- PBT catches: none (no property test in this task).
- Notes: the `index.ts` export was left out because another parallel task has uncommitted edits in that file; add `export { ... } from './revocation-store.js'` when it is committed.
