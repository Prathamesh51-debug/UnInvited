## 2026-11-25: engine-remote-rules task 8.3 Wire `serve --http` into the CLI
- Kiro features: specs (tasks.md named the files and proof commands), steering (tech.md Windows spawn rules and hygiene conventions shaped the bin test and the stdout callback), hooks (PreTaskExec journal step).
- PBT catches: none (no new property tests; the existing hygiene test caught a `process.stdout` use in serve.ts, fixed by injecting the writer from the bin).
- Notes: also gave revocation.property.test.ts an explicit 120 s timeout in a separate commit. Windows kills the child on SIGTERM without handlers, so the exit-code-0 check runs on POSIX only.
