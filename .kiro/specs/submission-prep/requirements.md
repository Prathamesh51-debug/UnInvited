# Requirements Document

## Introduction

This spec prepares UnInvited for judging: README rewrite, three drafts, a fresh-clone check, and a pre-public audit. It needs no user account and does not publish, record, or change visibility.

## Glossary

- **README**: `README.md`. **Writeup**: `docs/kiro-writeup.md`. **Post_Drafts**: `docs/post-drafts.md`. **Video_Script**: `docs/video-script.md`. **Audit**: `docs/pre-public-audit.md`.
- **Fresh_Clone_Script**: `scripts/fresh-clone-check.mjs`. **Fresh_Clone_Lib**: `scripts/fresh-clone-lib.mjs`.
- **Secret_Scanner**: `scripts/scan-secrets.mjs`. **Docs_Test**: `submission-docs.test.ts` in `apps/dashboard-server/test/`.
- **Author_Marker**: the text `TODO(author):`. **Live_URL**: `https://uninvited.onrender.com`.

## Requirements

### Requirement 1: Judge-facing README

**User Story:** As a judge, I want a short intro, so that I can try UnInvited quickly.

#### Acceptance Criteria

1. THE README SHALL replace the Status section with an intro holding the `product.md` pitch and the Live_URL, with no "Day 1" text.
2. THE README SHALL give a try-it path: live dashboard first, then `uninvited ui` locally.
3. THE README SHALL state what is real (gateway, tokens, upstream servers) and what is scripted (the dashboard's agents).
4. THE README SHALL list both checks, narrowing rules, revoke, `serve --http`, and the console.
5. THE README SHALL keep every existing technical section.
6. WHEN an existing README fact disagrees with the code or `package.json` scripts, THE README SHALL be corrected to match the code.

### Requirement 2: Kiro write-up draft

**User Story:** As the author, I want a draft of how Kiro was used, so that the submission form is quick to fill in.

#### Acceptance Criteria

1. THE Writeup SHALL have one entry per `.kiro/specs/` directory: what it built and a journal or commit citation.
2. WHERE a journal entry or commit records a bug found by a property test or review, THE Writeup SHALL describe it and cite it.
3. THE Writeup SHALL cover the four steering files, the four hooks (the write guard ships disabled), the Power, DR-0 to DR-4, the design-first workflow, and parallel task waves.
4. THE Writeup SHALL mark parts needing the author's experience with an Author_Marker and invent no experience, quote, or measurement.

### Requirement 3: Post drafts

**User Story:** As the author, I want post drafts, so that I can publish after adding my voice.

#### Acceptance Criteria

1. THE Post_Drafts SHALL hold a blog draft of 500 to 700 words that says it is written for the Kiroween 2026 hackathon.
2. THE Post_Drafts SHALL hold a social draft of at most 279 characters beginning with `#KiroweenHackathon26`.
3. THE Post_Drafts SHALL state only facts from the README or Writeup and mark personal voice with an Author_Marker.

### Requirement 4: Video script

**User Story:** As the author, I want a timed shot list, so that the video fits the Devpost limit.

#### Acceptance Criteria

1. THE Video_Script SHALL list timed segments summing to at most 170 seconds.
2. THE Video_Script SHALL cover the live dashboard, the console, a changeling swap blocked, a narrowed invitation denied, and Kiro using the gateway.
3. THE Video_Script SHALL list exact pre-recording commands from the README or `docs/kiro-demo.md`, with an Author_Marker on spoken lines needing the author's voice.

### Requirement 5: Fresh-clone argument handling

**User Story:** As the author, I want predictable arguments, so that a typo does not start a long run.

#### Acceptance Criteria

1. THE Fresh_Clone_Lib SHALL provide `parseArgs`, `planSteps`, and `formatReport`.
2. WHEN `parseArgs` receives valid `--source`, `--keep`, `--scenario`, or `--only` values, THE Fresh_Clone_Lib SHALL return the parsed options.
3. IF `parseArgs` receives an unknown flag, a missing value, an unknown scenario, or an unknown step, THEN THE Fresh_Clone_Lib SHALL return an error message and THE Fresh_Clone_Script SHALL exit with code 2.
4. THE Fresh_Clone_Lib SHALL build each command from fixed constant strings plus a known scenario name.
5. THE Fresh_Clone_Lib SHALL report exit code 0 when no step failed, and 1 otherwise.

### Requirement 6: Fresh-clone run

**User Story:** As the author, I want proof that a clean checkout works, so that judges can install it.

#### Acceptance Criteria

1. THE Fresh_Clone_Script SHALL clone the local repo into a temporary directory without network access.
2. THE Fresh_Clone_Script SHALL run frozen-lockfile install, typecheck, build, tests with `FC_NUM_RUNS=100`, one scenario, and a start and stop of `uninvited ui`, in that order.
3. WHEN a step fails, THE Fresh_Clone_Script SHALL skip later steps and exit with code 1.
4. THE Fresh_Clone_Script SHALL print one PASS, FAIL, or SKIP line per step, never print the console secret, and remove the temporary directory unless `--keep` is given.
5. THE Audit SHALL record one real run, including any failing step and its cause.

### Requirement 7: Pre-public audit

**User Story:** As the author, I want an audit before going public, so that nothing private is published.

#### Acceptance Criteria

1. THE Audit SHALL record the Secret_Scanner result over full history as rule, commit, and path, never the matched text.
2. THE Audit SHALL list tracked files with local absolute paths, personal data beyond the license name and commit email, or binaries over 1 MiB, without deleting any.
3. THE `.gitignore` SHALL cover `.uninvited/` and the root `uninvited.lock`, and THE Audit SHALL record why.
4. THE Audit SHALL confirm an MIT `LICENSE` and a tracked `.kiro/`.
5. THE Audit SHALL end with an author checklist including `gh repo edit --visibility public`.

### Requirement 8: Document checks

**User Story:** As the author, I want automated checks on the drafts, so that limits are not missed.

#### Acceptance Criteria

1. THE Docs_Test SHALL fail WHEN the README has "Day 1" or lacks the Live_URL, or the Writeup lacks an Author_Marker or omits a `.kiro/specs/` directory name.
2. THE Docs_Test SHALL fail WHEN the social draft exceeds 279 characters or lacks the leading hashtag.
3. THE Docs_Test SHALL fail WHEN Video_Script segments sum to more than 170 seconds.
