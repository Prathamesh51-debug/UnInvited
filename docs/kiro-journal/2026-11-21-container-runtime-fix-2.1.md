## 2026-11-21: container-runtime-fix task 2.1 Verify with Docker or a simulated layout, then finalize the Dockerfile
- Kiro features: specs (requirements 1.2, 1.3, 1.6, 2.1, 2.2 and the design fallback defined what to check); steering (tech.md commit and Windows rules).
- PBT catches: none (container configuration, no property tests).
- Notes: Docker 29.5.3 is installed but its daemon was not running, so I used the simulated layout. The filtered install worked, so no fallback was needed. The Dockerfile had no UNVERIFIED text left and needed no edit.
