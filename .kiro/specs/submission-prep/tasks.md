# Implementation Plan: submission-prep

## Overview

Build the fresh-clone check, write the audit and drafts from repo evidence, rewrite the README top, then add document checks.

## Tasks

- [x] 1. Fresh-clone check
  - [x] 1.1 Write `scripts/fresh-clone-lib.mjs` and `.d.mts`
    - `parseArgs`, `planSteps`, `formatReport`
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5_

  - [x] 1.2 Write `scripts/fresh-clone-check.mjs`
    - Local clone, ordered steps, PASS/FAIL/SKIP lines, cleanup
    - _Requirements: 5.3, 6.1, 6.2, 6.3, 6.4_

  - [x] 1.3 Write tests in `apps/dashboard-server/test/fresh-clone.test.ts` and `fresh-clone.property.test.ts`
    - Examples for flags and exit 2
    - **Property 1: parseArgs total and bounded**
    - **Property 2: report exit code and no secret text**
    - **Property 3: fixed command set**
    - **Validates: Requirements 5.2, 5.3, 5.4, 5.5, 6.4**

- [x] 2. Audit
  - [x] 2.1 Write `docs/pre-public-audit.md`
    - Run the secret scanner; search tracked files for local paths, personal data, large binaries; check `LICENSE` and `.kiro/`
    - Add `uninvited.lock` to `.gitignore` and record why
    - End with the author checklist and `gh repo edit --visibility public`
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5_

  - [x] 2.2 Run the fresh-clone check once and record the result in the audit
    - Fix a failure only if the script is at fault; report product failures
    - _Requirements: 6.5_

- [x] 3. README
  - [x] 3.1 Replace the Status section with the judge-facing intro
    - Pitch, Live_URL, try-it path, real versus scripted, feature list
    - _Requirements: 1.1, 1.2, 1.3, 1.4_

  - [x] 3.2 Correct the remaining sections against the code
    - Compare commands with `package.json` scripts and the gateway bin
    - _Requirements: 1.5, 1.6_

- [x] 4. Drafts
  - [x] 4.1 Write `docs/kiro-writeup.md`
    - Per-spec entries, bugs caught, steering, hooks, Power, DR-0 to DR-4, workflow, task waves
    - _Requirements: 2.1, 2.2, 2.3, 2.4_

  - [x] 4.2 Write `docs/post-drafts.md`
    - Blog draft and social draft within the limits
    - _Requirements: 3.1, 3.2, 3.3_

  - [x] 4.3 Write `docs/video-script.md`
    - Timed segments for the five shots and the pre-recording commands
    - _Requirements: 4.1, 4.2, 4.3_

- [x] 5. Document checks
  - [x] 5.1 Write `apps/dashboard-server/test/submission-docs.test.ts`
    - README, write-up, social draft, and video-sum examples
    - _Requirements: 8.1, 8.2, 8.3_

- [x] 6. Final checkpoint
  - Run `pnpm -r typecheck` and `pnpm --filter @uninvited/dashboard-server test`. Ensure all tests pass, ask the user if questions arise.

## Notes

- Task 6 is a checkpoint: it runs typecheck, all package tests, and the history-wide secret scan.
- Author-only items (video, posts, going public) stay as `TODO(author):` markers and in the audit checklist.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1", "3.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "3.2", "4.1"] },
    { "id": 2, "tasks": ["2.2", "4.2", "4.3"] },
    { "id": 3, "tasks": ["5.1"] }
  ]
}
```
