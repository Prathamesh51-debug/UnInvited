## 2026-11-22: change-watch task 8.1 Implement `runDiffCi` and markdown rendering
- Kiro features: specs (requirements 2.1-2.6 and the design's `runDiffCi` algorithm set the exit-code and summary contract); steering (`tech.md`/`testing.md` fixed conventions and commands).
- PBT catches: none (Property 4 is task 8.2).
- Notes: `diff --ci` never writes the lock; unreachable servers print the reason code only, never upstream error text.
