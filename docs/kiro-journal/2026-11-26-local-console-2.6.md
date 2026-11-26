## 2026-11-26: local-console task 2.6 Property test: console invitations equal CLI invitations and only narrow
- Kiro features: specs (design.md Property 3 gave the exact claim and the shared-authority setup); property-based testing (fast-check compared Verdicts of console and `runCli invite` tokens, then checked child-allows implies parent-allows along narrowing chains).
- PBT catches: none in the product code. First run failed on a test-generator bug (sessions shorter than 8 characters give `session_invalid`); fixed the generator, not the property.
- Notes: tokens are randomized, so the test compares authorize decisions for generated tools, paths (including hostile ones), argValues, session, and times.
