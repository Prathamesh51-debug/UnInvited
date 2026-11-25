## 2026-11-25: engine-remote-rules task 2.1 Echo HTTP demo server for tests
- Kiro features: specs (requirements, design, and tasks fixed the file names, the `127.0.0.1:0` binding and the exported API); steering (tech.md import paths and ESM `.js` suffix rules).
- PBT catches: none
- Notes: checked with a throwaway client-to-server smoke test (listTools and callTool over real loopback HTTP), then deleted it. Task 2.2 adds the permanent tests.
