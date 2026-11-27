# Design Document: submission-prep

## Overview

Adds a fresh-clone check script with tests, a pre-public audit, a README top rewrite, three drafts (write-up, posts, video script), and a test of document limits.

Assumptions (no questions asked):
- Scripts are Node built-ins `.mjs`. Tests are TypeScript in `apps/dashboard-server/test/`, beside the smoke script's tests.
- Devpost rules (fetched): public GitHub repo with a license, YouTube video under three minutes, live URL. The blog must name the Kiroween 2026 hackathon; the social post must begin with `#KiroweenHackathon26`.
- Root `uninvited.lock` is an untracked local artifact of `approve`, so it gets ignored.
- No personal experience, quote, or metric is invented; `TODO(author):` marks those spots.

## Architecture

Three independent parts, no runtime coupling:

- `scripts/fresh-clone-lib.mjs` holds the pure functions. `scripts/fresh-clone-check.mjs` is the thin runner that clones, spawns steps, and prints a report.
- Markdown documents under `docs/` and the README top, written from repo evidence.
- Vitest checks in `apps/dashboard-server/test/` for the script library and the document limits.

## Data Models

The shapes are `Options`, `Step`, and `StepResult`, shown under Components and Interfaces. Documents are plain Markdown files with no schema. `docs/pre-public-audit.md`, `docs/kiro-writeup.md`, `docs/post-drafts.md`, and `docs/video-script.md` are the four new documents.

## Components and Interfaces

```typescript
type StepName = 'install' | 'typecheck' | 'build' | 'test' | 'scenario' | 'ui';
interface Options { source: string; keep: boolean; scenario: string; steps: StepName[] }
type Parsed = { ok: true; options: Options } | { ok: false; message: string };
interface Step { name: StepName; command: string; env: Record<string, string> }
interface StepResult { name: StepName; status: 'pass' | 'fail' | 'skipped'; ms: number }

parseArgs(argv: string[], cwd: string): Parsed   // --source --keep --scenario --only
planSteps(options: Options): Step[]              // constant command strings
formatReport(r: StepResult[]): { text: string; exitCode: 0 | 1 }
```

The runner clones with `git clone --quiet <source> <tmp>`, runs each step per the `tech.md` spawn rules, and cleans up in `finally`. The `ui` step builds the console UI, starts `uninvited ui`, waits for the `#secret=` line without printing it, then kills the child. The clone holds committed content only. A failed step skips the rest and exits 1.

## Correctness Properties

*A property is a characteristic that should hold across all valid executions of a system.*

Property 1: For any argv array, `parseArgs` returns `ok: true` with a known scenario and known steps, or `ok: false` with a non-empty message, and never throws.

**Validates: Requirements 5.2, 5.3**

Property 2: For any list of step results, `formatReport` gives exit code 0 exactly when no result is `fail`, has one line per result, and never contains `secret=`.

**Validates: Requirements 5.5, 6.4**

Property 3: For any options, every command from `planSteps` is in the fixed set or is `pnpm scenario <name>` with a known name.

**Validates: Requirements 5.4**

## Error Handling

Bad arguments print a message and exit 2. A failed step marks the remaining steps `skipped` and exits 1. The temporary clone is removed in `finally` unless `--keep` is set.

## Testing Strategy

fast-check Properties 1 to 3 plus example tests for flags, exit 2, and document limits. The real run is recorded in the audit.

## Security Considerations

Only constant command strings are spawned. Docs hold no tokens, keys, or local paths. No dependencies are added.
