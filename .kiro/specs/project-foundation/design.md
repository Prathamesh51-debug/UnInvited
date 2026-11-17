# Design Document: project-foundation

## Overview

UnInvited is an MCP security gateway for the Kiroween 2026 hackathon (Frankenstein category, due 2026-12-04 14:00 PT). It blocks any MCP `tools/call` request that fails either of two checks: the tool's fingerprint and server identity must match the approval pinned in `uninvited.lock`, and the caller's Biscuit capability token (an "invitation") must grant the call. Invitations can only be narrowed (attenuated) as agents pass them on. This spec covers Day 1 (Task 1) only: the repository foundation that every later task builds on.

Day 1 produces three kinds of output. The first is a permanent foundation: a pnpm workspace pinned to pnpm 10.34.9, the `@uninvited/core` package with Vitest and fast-check wired up, a GitHub Actions workflow, four Kiro steering files, two Kiro hooks, and a Kiro journal. The second is a set of throwaway experiments (spikes) in a private workspace package, `@uninvited/spikes`. The spikes answer the questions that block later tasks: does `@biscuit-auth/biscuit-wasm` load in plain Node 24, in Vitest, and in Vite; which MCP TypeScript SDK major version can connect a client and server in one process for tests; and which Node flags later `mcp.json` entries need. The third is a set of decisions: evidence-backed decision records (DRs) in `.kiro/steering/tech.md`, a gateway survey table in `.kiro/steering/product.md`, and one local git commit.

The work runs on Windows with PowerShell 7 and must fit in about 5 hours, with the spikes time-boxed to 2 hours and the survey to 30 minutes. Nothing from later tasks is built here: no fingerprinting, demo servers, gateway, `uninvited.config.json`, `.kiro/settings/mcp.json`, dashboard (beyond a Vite load check), Kiro Power, deployment, or push.

### Spec-time research snapshot (2026-11-16)

These facts were checked while writing this design. Versions are checked again at implementation time; `pnpm-lock.yaml` and `tech.md` record what actually gets installed.

| Topic | Finding | Source | Effect on design |
|---|---|---|---|
| Kiro hook schema | `{"version":"v1","hooks":[...]}` with `name`, `description`, `trigger`, `matcher`, `action`, `timeout` (seconds, default 60, ignored for agent actions), `enabled` | [Kiro hooks](https://kiro.dev/docs/hooks/) | Hook files follow this schema |
| Kiro trigger IDs | File Save is `PostFileSave`: fires when the agent saves or modifies a file; the matcher is a regex on the file path; cannot block. Post Task Execution is `PostTaskExec`: fires after a spec task; no matcher; cannot block. `PreTaskExec` fires before a spec task starts and takes no matcher; a command action that exits with code 2 blocks the task, and an agent action injects a prompt and cannot block. Kiro's task runner passes the instructions from a successful `PreTaskExec` hook to the sub-agent that executes the task | [IDE 1.0 trigger mapping](https://kiro.dev/docs/ide/whats-new-v1/hooks/), [hook types](https://kiro.dev/docs/hooks/types/), Kiro task-runner orchestration rules | All three identifiers confirmed. The hooks use `PostFileSave` and `PreTaskExec` |
| Kiro blocking exit code | Exit code 2 from a command action is the documented blocking code. Besides `PreTaskExec`, it blocks `PreToolUse` and `UserPromptSubmit`. Any other non-zero exit code counts as an error, not a block | [IDE 1.0 trigger mapping](https://kiro.dev/docs/ide/whats-new-v1/hooks/) | Not used on Day 1. Kept for the PreToolUse hook in Task 12 |
| Kiro steering | Front matter `inclusion: always`, `fileMatch` (with `fileMatchPattern`, a string or array), `manual`, or `auto` (with required `name` and `description`) | [Kiro steering](https://kiro.dev/docs/steering/) | Front matter shown in C4 |
| Node WASM ES modules | The Node 24.5.0 release notes list "Unflag --experimental-wasm-modules" (nodejs/node#57038). The feature is still experimental | [Node 24.5.0 notes](https://nodejs.org/en/blog/release/v24.5.0) | Expect no flag on 24.11.1; the spike verifies |
| Node release lines | v24 "Krypton" has been Maintenance LTS since 2026-10-20, end of life 2028-04-30. v26 "Lithium" has been Active LTS since 2026-10-28. Latest 24.x is 24.22.3 (2026-11-10) | [Release schedule](https://github.com/nodejs/Release), nodejs.org/dist/index.json | Node 24 stays (DR-4); the plan's "Active LTS" wording is corrected |
| Biscuit package | `@biscuit-auth/biscuit-wasm` dist-tags: `latest` 0.6.0, `next` 0.6.0-beta.2. Apache-2.0. `exports` has only an `import` condition (`./module/biscuit.js`), whose first line is `import * as wasm from "./biscuit_bg.wasm"` (wasm-bindgen bundler output) | `npm view`, unpkg | Pin 0.6.0. Loading needs Node's WASM ES module support or a bundler plugin |
| Biscuit 0.6.0 API | Typings show `new KeyPair(algorithm: SignatureAlgorithm)`, `BiscuitBuilder.build(root: PrivateKey)`, `Biscuit.appendBlock(block)`, `Biscuit.fromBase64(data, root: PublicKey)`, `AuthorizerBuilder.buildAuthenticated(token)`, `Authorizer.authorize(): number`, and tagged templates `biscuit`, `block`, `authorizer`. The guide at doc.biscuitsec.org still shows the 0.4 API (`addToken`, `append`). The typings declare both `class AuthorizerBuilder` and a middleware `type AuthorizerBuilder` | unpkg `module/biscuit.d.ts`, [Biscuit Node guide](https://doc.biscuitsec.org/usage/nodejs) | The sketch follows the typings; `skipLibCheck` is required |
| MCP SDK | `@modelcontextprotocol/sdk` 1.32.2 (MIT). `@modelcontextprotocol/server` and `@modelcontextprotocol/client` 2.4.0 on `latest` (Apache-2.0), both depending on `@modelcontextprotocol/core` 2.4.0 and `zod` ^4.2.0. Both index typings export `InMemoryTransport`. The server has a `./stdio` subpath | `npm view`, unpkg typings | v2 looks eligible; the decision procedure still runs |
| Tool versions | typescript 7.0.2, vitest 5.1.0, vite 8.3.8, fast-check 4.10.2, vite-plugin-wasm 3.6.0, zod 4.6.7, @types/node 24.19.2 (latest 24.x) | `npm view` | Config syntax must be checked against these major versions' docs |
| TypeScript defaults | Since TypeScript 6.0, `types` defaults to `[]` and `strict` defaults to on | [tsconfig `types`](https://www.typescriptlang.org/tsconfig/types.html) | `types` and `strict` are set explicitly |
| git identity | `user.name` and `user.email` are set in this environment | `git config --get` | The commit should not fail on identity |

### Changes from the plan's facts

- **Biscuit version:** pin `0.6.0`, the current stable `latest`. The plan named `0.6.0-beta.1`, which is no longer the newest release.
- **Node LTS status:** Node 24 has been in Maintenance LTS since 2026-10-20, and Node 26 is the Active LTS. Node 24 remains a sound choice for Day 1: it is installed (24.11.1), it is supported until 2028-04-30, and upgrading the local install needs admin rights. DR-4 records this.
- **MCP SDK:** v2 is a stable release whose typings export an in-memory transport, so the decision procedure will probably choose v2.
- **Journal hook:** use `PreTaskExec` and one entry file per spec task, instead of the plan's Post Task Execution trigger. C5 explains why.

## Architecture

### Repository layout at the end of Day 1

```text
d:\Kiroween\
├── .github/workflows/ci.yml
├── .kiro/
│   ├── hooks/
│   │   ├── kiro-journal.json
│   │   └── test-core-on-save.json
│   ├── specs/project-foundation/      .config.kiro, design.md, requirements.md, tasks.md
│   └── steering/
│       ├── product.md                 inclusion: always
│       ├── tech.md                    inclusion: always
│       ├── security-invariants.md     inclusion: always
│       └── testing.md                 inclusion: fileMatch **/*.test.ts
├── docs/kiro-journal.md
├── docs/kiro-journal/                 one entry file per spec task, written through the kiro-journal hook
├── packages/core/                     @uninvited/core
│   ├── package.json, tsconfig.json, vitest.config.ts
│   ├── src/index.ts
│   └── test/
│       ├── setup/fast-check.ts        FC_NUM_RUNS -> fc.configureGlobal
│       ├── verdict.test.ts
│       ├── verdict.property.test.ts
│       ├── num-runs.test.ts
│       └── num-runs.property.test.ts  (optional)
├── scripts/hooks/
│   ├── run-core-tests.mjs             hook command, Node built-ins only
│   └── matcher.test.mjs               (optional, node:test)
├── spikes/                            @uninvited/spikes (private, throwaway)
│   ├── package.json, tsconfig.json, vitest.config.ts
│   ├── test/setup/fast-check.ts       copy of the core setup
│   ├── biscuit/                       scenario.ts, cli.ts, biscuit.test.ts, scope.property.test.ts,
│   │                                  widening.property.test.ts*, injection.property.test.ts*, EVIDENCE.md
│   ├── macaroon/                      only if the fallback runs
│   ├── mcp/                           greet-server.ts, greet.test.ts, EVIDENCE.md
│   └── vite-check/                    index.html, main.ts, vite.config.ts
├── .editorconfig, .gitattributes, .gitignore, .nvmrc
├── LICENSE, README.md
├── package.json, pnpm-lock.yaml, pnpm-workspace.yaml
└── tsconfig.base.json
```

Files marked `*` belong to optional test tasks. `apps/` is listed in the workspace globs but stays empty until the gateway and dashboard tasks.

### Package boundaries

```mermaid
graph LR
  root["Root workspace<br/>private, no dependencies"]
  core["@uninvited/core<br/>dev: typescript, vitest, fast-check, @types/node"]
  spikes["@uninvited/spikes (private)<br/>biscuit-wasm, MCP SDK, zod, vite, vite-plugin-wasm"]
  runner["scripts/hooks/run-core-tests.mjs<br/>Node built-ins only"]
  hook[".kiro/hooks/test-core-on-save.json"]
  ci[".github/workflows/ci.yml"]
  root -- "pnpm -r test, pnpm -r typecheck" --> core
  root -- "pnpm -r test, pnpm -r typecheck, pnpm spike" --> spikes
  hook -- "PostFileSave" --> runner
  runner -- "pnpm --filter @uninvited/core test" --> core
  ci -- "install, typecheck, test" --> root
```

There is no edge between `@uninvited/core` and `@uninvited/spikes`, in either direction.

### Where the spikes live

| Option | Isolation from core | Runs under `pnpm -r` | Cleanup | Result |
|---|---|---|---|---|
| A. `scripts/` with spike dependencies in the root `package.json` | Poor. Node resolves a bare import by walking up from `packages/core/src` to the root `node_modules`, so core code could import Biscuit without declaring it (a phantom dependency) | No. Needs extra root scripts and a root Vitest config | Remove dependencies by hand | Rejected |
| B. Private workspace package `spikes/` (`@uninvited/spikes`) | Good. Its dependencies are linked into `spikes/node_modules`, which is never on core's resolution path | Yes, `test` and `typecheck` are picked up automatically | Delete the folder and one workspace line | **Chosen** |
| C. devDependencies of `packages/core` | None | Yes | Messy | Rejected |
| D. `apps/spikes` plus `apps/spike-vite` | Good | Yes | Two packages sitting next to the real apps | Rejected |

Reasons for B:

1. pnpm links each package's direct dependencies into that package's own `node_modules`. Core's resolution path is `packages/core/node_modules`, `packages/node_modules`, then the root `node_modules`, so it never sees `spikes/node_modules`. TypeScript fails to resolve an undeclared import, which turns accidental leaks into typecheck errors. The root package has no dependencies, so the root `node_modules` holds nothing that core could pick up. The implementer confirms that pnpm 10's `public-hoist-pattern` default is empty.
2. `pnpm -r test` and `pnpm -r typecheck` cover the spikes without extra wiring, so the MCP hello-world test and the Biscuit Vitest check run in `pnpm test` and in CI.
3. The Vite check lives in `spikes/vite-check/` instead of a separate `apps/spike-vite`, so all throwaway code sits in one folder that can be deleted in one step.

### Toolchain and command flow

```mermaid
sequenceDiagram
  participant Dev as PowerShell in d:\Kiroween
  participant Shim as pnpm shim (Corepack 0.34.2)
  participant Pnpm as pnpm 10.34.9
  participant Pkgs as core and spikes packages
  Dev->>Shim: pnpm test
  Shim->>Shim: read packageManager pnpm@10.34.9 from package.json
  Shim->>Pnpm: launch bin/pnpm.cjs
  Pnpm->>Pkgs: run the test script in each package (-r)
  Pkgs-->>Dev: vitest run output and exit code
```

The root `package.json` with `packageManager` must exist before the first `pnpm` call. Without it, Corepack picks pnpm 12.21.0, whose `bin/pnpm.mjs` Corepack 0.34.2 cannot launch.

## Sequence Diagrams

### Core tests on save (PostFileSave hook)

```mermaid
sequenceDiagram
  participant Agent as Kiro agent
  participant Hooks as Kiro hook engine
  participant Runner as run-core-tests.mjs
  participant Shell as cmd.exe or /bin/sh
  participant Pnpm as pnpm 10.34.9
  participant Vitest as vitest run in packages/core
  Agent->>Hooks: saves packages\core\src\index.ts
  Hooks->>Hooks: matcher regex matches the file path
  Hooks->>Runner: node scripts/hooks/run-core-tests.mjs (event JSON on stdin)
  Runner->>Shell: spawn constant command, shell true, cwd repo root
  Shell->>Pnpm: pnpm.CMD (Corepack shim)
  Pnpm->>Vitest: run the core test script
  Vitest-->>Runner: exit code 0 or 1, output streamed
  Runner-->>Hooks: same exit code
```

### Kiro journal (PreTaskExec hook)

```mermaid
sequenceDiagram
  participant User
  participant Spec as Kiro spec task runner
  participant Hooks as Kiro hook engine
  participant Agent as Task sub-agent
  participant Entries as docs/kiro-journal/
  User->>Spec: Start task, or Run all tasks
  Spec->>Hooks: task about to start
  Hooks->>Hooks: fire PreTaskExec (kiro-journal)
  Hooks-->>Spec: journal prompt
  Spec->>Agent: task prompt plus journal prompt
  Agent->>Agent: execute the task
  Agent->>Entries: create one entry file
  Agent-->>Spec: task complete
```

### Biscuit spike (`pnpm spike`)

```mermaid
sequenceDiagram
  participant CLI as biscuit/cli.ts on plain node
  participant S as biscuit/scenario.ts
  participant B as biscuit-wasm
  CLI->>S: createSpikeTokens()
  S->>B: new KeyPair(Ed25519)
  S->>B: build root token with the right fact, sign with private key
  S->>B: appendBlock with the /case/42/ check
  S->>B: toBase64 then fromBase64 with the root public key
  S-->>CLI: rootToken, attenuatedToken
  CLI->>S: authorizeRead(attenuatedToken, /case/42/notes.md)
  S->>B: authorizer, buildAuthenticated, authorize
  B-->>S: policy index 0
  S-->>CLI: ALLOW
  CLI->>S: authorizeRead(attenuatedToken, /hr/salaries.csv)
  B-->>S: throws a logic failure
  S-->>CLI: DENY, reason logic
  CLI->>CLI: print both lines, exit 0
```

### MCP hello world (Vitest)

```mermaid
sequenceDiagram
  participant T as mcp/greet.test.ts
  participant C as Client
  participant P as InMemoryTransport pair
  participant Srv as McpServer with greet
  T->>Srv: createGreetServer()
  T->>P: createLinkedPair()
  T->>Srv: connect(serverTransport)
  T->>C: connect(clientTransport)
  C->>Srv: initialize through P
  T->>C: listTools()
  C->>Srv: tools/list
  Srv-->>C: greet
  T->>C: callTool greet with name Ada
  C->>Srv: tools/call
  Srv-->>C: text content Hello, Ada!
  T->>C: close()
  T->>Srv: close()
```

### CI

```mermaid
flowchart LR
  A[checkout] --> B["pnpm/action-setup<br/>reads packageManager"]
  B --> C["actions/setup-node<br/>node-version-file .nvmrc, cache pnpm"]
  C --> D[pnpm install --frozen-lockfile]
  D --> E[pnpm -r typecheck]
  E --> F["pnpm test<br/>FC_NUM_RUNS=200"]
```

## Components and Interfaces

### C1. Root workspace files

**Purpose**: Pin the toolchain, define the workspace, and hold repo-wide settings. The root package has no dependencies.

`package.json`:

```json
{
  "name": "uninvited",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "license": "MIT",
  "packageManager": "pnpm@10.34.9",
  "engines": { "node": ">=24.11.1" },
  "scripts": {
    "test": "pnpm -r test",
    "typecheck": "pnpm -r typecheck",
    "spike": "pnpm --filter @uninvited/spikes spike"
  }
}
```

- `pnpm -r` skips the root project unless `--include-workspace-root` is passed, so `test` does not call itself.
- `engines.node` has no upper bound. pnpm refuses to install when the project's own `engines` field doesn't match, and an upper bound would lock out judges who run Node 26.
- There is no `lint` script on Day 1. The plan lists it as optional; `tsc` in strict mode catches type errors, and ESLint support for TypeScript 7 would need its own compatibility check.
- If optional task 6.4 is done, `test` becomes `pnpm -r test && node --test "scripts/hooks/*.test.mjs"`.

`pnpm-workspace.yaml`:

```yaml
packages:
  - packages/*
  - apps/*
  - spikes

# One version per shared dev tool. Exact versions are re-checked with npm view at implementation time.
catalog:
  typescript: 7.0.2
  vitest: 5.1.0
  fast-check: 4.10.2
  '@types/node': 24.19.2
```

Workspace packages reference shared tools as `"vitest": "catalog:"`, so core and spikes cannot drift apart.

`tsconfig.base.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022"],
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "noFallthroughCasesInSwitch": true,
    "forceConsistentCasingInFileNames": true,
    "verbatimModuleSyntax": true,
    "isolatedModules": true,
    "erasableSyntaxOnly": true,
    "skipLibCheck": true,
    "types": []
  }
}
```

- `erasableSyntaxOnly` bans enums, namespaces, and parameter properties, so every TypeScript file can also run under Node's built-in type stripping. The spikes depend on this.
- `skipLibCheck` is required because the Biscuit typings declare `AuthorizerBuilder` twice.
- `types: []` matches the TypeScript 6+ default. Each package lists the types it needs.

`.gitignore`:

```gitignore
# Dependencies and build output
node_modules/
dist/
coverage/
*.tsbuildinfo

# Secrets: never commit
.env*
*.key
*.pem
.uninvited/

# Logs and OS files
*.log
.DS_Store
Thumbs.db

# .kiro/ must stay tracked (hackathon rule). Do not add it here.
```

`.uninvited/` guards against an accidental copy of the key directory, which belongs in `~/.uninvited/`.

`.editorconfig`:

```ini
root = true

[*]
charset = utf-8
end_of_line = lf
insert_final_newline = true
indent_style = space
indent_size = 2
trim_trailing_whitespace = true

[*.md]
trim_trailing_whitespace = false
```

`.gitattributes`:

```gitattributes
* text=auto eol=lf
*.wasm binary
*.png binary
*.jpg binary
*.ico binary
```

`.nvmrc` contains `24`. Locally this means 24.11.1. In CI, `actions/setup-node` resolves it to the latest 24.x, which picks up security patches. `engines` sets 24.11.1 as the minimum, which is the version the spike evidence comes from.

`LICENSE` holds the MIT License text, unchanged from the SPDX/choosealicense.com template, with the copyright line `Copyright (c) 2026 <COPYRIGHT HOLDER>`. The placeholder is flagged to the user. GitHub's license detection matches the license body, so the placeholder does not affect detection, but the body must not be edited.

`README.md` outline:

```markdown
# UnInvited

<one-line pitch: an MCP security gateway that blocks tool calls from tools you didn't approve
or callers whose invitation doesn't cover the call>

## Status
- Day 1 (project foundation): workspace, CI, Kiro steering and hooks, Biscuit and MCP SDK spikes.
- Not functional yet; the gateway arrives in later tasks.
- Requires Node 24.11.1 or later and pnpm 10.34.9 (through Corepack and the packageManager field).

## Kiro
`.kiro/` holds the specs, steering files, and hooks used to build this project.

## License
MIT (see LICENSE).
```

### C2. `@uninvited/core`

**Purpose**: The future security library. On Day 1 it holds one trivial, domain-flavored export, so that the Vitest, fast-check, and `FC_NUM_RUNS` setup is proven before real code arrives.

**Interface**:

```typescript
// packages/core/src/index.ts

/** Result of a gateway check. The UI calls a DENY "UnInvited". */
export type Verdict = 'ALLOW' | 'DENY';

/**
 * Deny-overrides with default deny: ALLOW only when there is at least one verdict
 * and none of them is DENY. This is the seed of the gateway rule "a call passes only
 * if every check passes". The Task 2 spec may replace it.
 */
export function combineVerdicts(verdicts: readonly Verdict[]): Verdict {
  return verdicts.length > 0 && verdicts.every((v) => v === 'ALLOW') ? 'ALLOW' : 'DENY';
}
```

**Files**:

`package.json`:

```json
{
  "name": "@uninvited/core",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "license": "MIT",
  "scripts": {
    "test": "vitest run",
    "typecheck": "tsc --noEmit -p tsconfig.json"
  },
  "devDependencies": {
    "@types/node": "catalog:",
    "fast-check": "catalog:",
    "typescript": "catalog:",
    "vitest": "catalog:"
  }
}
```

- `vitest run` never enters watch mode, so hooks and CI cannot hang.
- There are no runtime `dependencies`, and no `exports` or build step yet. The first task with a consumer of `@uninvited/core` (the gateway) adds them.
- `private: true` prevents an accidental publish.

`tsconfig.json`:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "types": ["node"] },
  "include": ["src", "test", "vitest.config.ts"]
}
```

Relative imports in core use the NodeNext `.js` suffix (`../src/index.js`), which tsc and Vite both map to the `.ts` source.

`vitest.config.ts`:

```typescript
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['./test/setup/fast-check.ts'],
  },
});
```

`test/setup/fast-check.ts`:

```typescript
import fc from 'fast-check';

export const DEFAULT_NUM_RUNS = 100;
const CANONICAL_POSITIVE_INT = /^[1-9][0-9]*$/;

/** Parses FC_NUM_RUNS. Unset or empty gives the default; anything non-canonical throws. */
export function resolveNumRuns(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_NUM_RUNS;
  const n = Number(raw);
  if (!CANONICAL_POSITIVE_INT.test(raw) || !Number.isSafeInteger(n)) {
    throw new Error(`FC_NUM_RUNS must be a positive integer such as 100, got "${raw}"`);
  }
  return n;
}

fc.configureGlobal({ numRuns: resolveNumRuns(process.env.FC_NUM_RUNS) });
```

- The setup file applies the count globally, so individual properties never pass `numRuns`.
- An invalid value fails the run. A typo such as `1O00` (letter O) would otherwise fall back to 100 runs without anyone noticing.
- The strict regex rejects spellings that `Number()` accepts, such as `'1e3'`, `'0x10'`, `' 50'`, and `'05'`.

**Tests**:

| File | Kind | Content |
|---|---|---|
| `test/verdict.test.ts` | Unit | `[]` gives DENY; `['ALLOW','ALLOW']` gives ALLOW; `['ALLOW','DENY']` gives DENY |
| `test/verdict.property.test.ts` | Property 1 | Generated verdict lists |
| `test/num-runs.test.ts` | Unit | unset or `''` gives 100; `'250'` gives 250; `'0'`, `'-5'`, `'+5'`, `'05'`, `'1.5'`, `'1e3'`, `'0x10'`, `' 50'`, `'50 '`, `'abc'`, and `'9007199254740993'` throw with `FC_NUM_RUNS` in the message; `fc.readConfigureGlobal().numRuns` equals `resolveNumRuns(process.env.FC_NUM_RUNS)` |
| `test/num-runs.property.test.ts` | Properties 2 and 3 (optional) | Round trip and rejection of non-canonical spellings |

### C3. CI workflow (`.github/workflows/ci.yml`)

**Purpose**: Typecheck and test on every push to `main` and every pull request. It only runs after the user adds a remote and pushes.

```yaml
name: ci

on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true

jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v<MAJOR>          # latest major on the releases page at implementation time
      - uses: pnpm/action-setup@v<MAJOR>         # no "version" input: reads packageManager
      - uses: actions/setup-node@v<MAJOR>
        with:
          node-version-file: .nvmrc
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm -r typecheck
      - run: pnpm test
        env:
          FC_NUM_RUNS: "200"
```

**Design notes**:
- `pnpm/action-setup` must run before `actions/setup-node`, because `cache: pnpm` needs pnpm on the PATH.
- `pnpm/action-setup` installs pnpm itself, so the local Corepack bug does not affect CI.
- The job runs on Linux only. Development already happens on Windows, so Linux is the platform that local runs don't cover. A Windows job can be added if path bugs appear (Task 6 normalization is a natural point).
- `FC_NUM_RUNS: "200"` doubles the property runs in CI and exercises the variable.
- `permissions: contents: read` is the least privilege the job needs.
- The implementer reads the latest major tag from github.com/actions/checkout/releases, github.com/pnpm/action-setup/releases, and github.com/actions/setup-node/releases, and records the tags in `tech.md`. Pinning actions to full commit SHAs would be stronger supply-chain hardening; it is listed as a follow-up, not a Day 1 change.

### C4. Steering files (`.kiro/steering/`)

**Purpose**: Persistent project context for Kiro. Each file starts with YAML front matter at the very first line.

**`product.md`**:

```markdown
---
inclusion: always
---
# UnInvited: product

## Pitch
## The two checks
  1. Tool identity: fingerprint + server identity must match the approval pinned in uninvited.lock
     ("Not who you invited" on mismatch).
  2. Authority: a Biscuit invitation that agents can only narrow, checked on every tools/call.
  Both must pass; anything else is denied (default deny).
## Main new idea
  Pinning plus attenuable capability tokens, enforced per call at runtime, across agent-to-agent delegation.
## Glossary

| Metaphor | Technical term |
|---|---|
| invitation | capability token (Biscuit) |
| host's invitation | root token |
| narrowing the invitation | attenuation |
| "UnInvited" | denied call |
| "Not who you invited" | tool fingerprint mismatch |
| rooms in a house | resource paths: `/case/42/*` is the study, `/hr/*` is the locked cellar |

The UI shows both labels, for example "Invitation (Biscuit token)".

## Gateway survey      (placeholder until task 12; table format in Data Models)
### Where UnInvited differs
## Non-goals
  - Not a sandbox or container runtime; not an OS-level shell guard.
  - Does not protect Kiro's shell tool; the PreToolUse hook guards write only.
  - Does not inspect prompts or model output for prompt injection.
  - Proxies tool traffic only; no MCP resources, prompts, sampling, or elicitation.
  - Local only: no remote, multi-user, or cloud deployment; not an identity provider.
## Hackathon context
  Kiroween 2026, Frankenstein category, due 2026-12-04 14:00 PT; solo; public repo, MIT, .kiro/ committed.
```

**`tech.md`**:

```markdown
---
inclusion: always
---
# UnInvited: tech

## Stack                      TypeScript 7 (strict, ES2022, NodeNext), Node 24, pnpm 10.34.9 via Corepack,
                              Vitest 5 + fast-check 4, GitHub Actions
## Packages and versions      table: package | exact version from pnpm-lock.yaml | used by
## Import paths               table: purpose | import specifier (filled from DR-1 and DR-2)
## Repository layout          short tree; spikes/ is throwaway and isolated from packages/*
## Commands (PowerShell)      install, test, typecheck, spike, spike:vite, FC_NUM_RUNS usage, hook runner
## Conventions                ESM only; .js suffix for relative imports in packages/*, .ts suffix in spikes/;
                              erasable syntax only; explicit "types"; exact pins for pre-1.0 and security deps;
                              no secrets in code or logs (see security-invariants.md)
## Windows rules              see "Windows handling for hooks" below; node scripts instead of shell scripts;
                              spawn pnpm with shell: true and a constant string; paths via node:path;
                              regexes accept both separators; $env:VAR syntax; no writes to D:\Program Files\nodejs
## CI                         action tags in use; what CI runs
## Decision records           DR-0 pnpm pin (complete on Day 1), DR-1 to DR-4 (completed in task 11)
```

DR-0 records the pnpm pin: Corepack 0.34.2 looks for `bin/pnpm.cjs`, pnpm 11 and later ship `bin/pnpm.mjs`, and pnpm 10.34.9 (2026-10-25) still ships `bin/pnpm.cjs`. Long command output does not go in `tech.md`, because the file is included in every Kiro interaction. Raw logs go in `spikes/*/EVIDENCE.md`, and each DR quotes a short excerpt and links to the log.

**`security-invariants.md`**:

```markdown
---
inclusion: always
---
# UnInvited: security invariants
Each rule has a one-line reason. Rules marked (Day 1) are enforced from the first commit.

1. Default deny: unmapped tools, unapproved tools, and unknown MCP methods are denied.
2. Normalize resource paths before any policy check. Reject "..", encoded separators (%2F, %5C, and
   their double-encoded forms), and paths that are not absolute.
3. Invitations (tokens) are bound to a session; a token from another session is denied.
4. Proxy only tool traffic (tools/list, tools/call) and notifications/tools/list_changed. MCP lifecycle
   messages (initialize, ping) are answered as the protocol requires; every other method is denied.
5. No secrets in code or logs (Day 1): .env*, *.key, *.pem are ignored; spikes never print private keys or tokens.
6. Root keys live in ~/.uninvited/ with owner-only permissions (0700 directory and 0600 files on POSIX;
   an ACL limited to the current user on Windows).
7. Never log the user's LLM API key and never send it to any server.
8. Local HTTP listens on 127.0.0.1 only and validates the Host and Origin headers (DNS rebinding defense).
9. The PreToolUse hook guards write only. Nothing in the project claims to protect shell.
10. Request data goes into Biscuit Datalog only as template parameters, never by string concatenation.
```

Rule 10 is an addition that comes out of the Biscuit spike design (see "Biscuit Datalog"). It is listed so the user can drop it if unwanted.

**`testing.md`**:

```markdown
---
inclusion: fileMatch
fileMatchPattern: "**/*.test.ts"
---
# UnInvited: testing
## Running            pnpm test (all), pnpm --filter <pkg> test (one), always "vitest run", never watch mode
## Files              packages/*/test/**/*.test.ts; properties in *.property.test.ts; spikes/ tests sit next to the code;
                      import describe/it/expect from "vitest" explicitly (no globals)
## fast-check         fc.assert(fc.property(...)) inside it(); no per-test numRuns;
                      FC_NUM_RUNS sets the run count globally (default 100, CI 200, must be a positive integer);
                      a failure prints a seed and path: reproduce with fc.assert(prop, { seed, path })
## Property IDs       P1 narrowing (an attenuated invitation never allows more than its parent),
                      P2 fingerprint (any change to a tool definition changes its fingerprint),
                      P3 gateway model test (gateway decisions match a reference model; runs in-process
                      with an in-memory MCP transport), NORM normalization (red-team S1, Task 6)
## Tags               test title starts with the ID ("P1: ..."); spec-local properties carry
                      // Feature: <spec>, Property <n>: <title>
## Generators         path segments exclude "..", "/", "\" and "%" until NORM exists
## Shared setup       core and spikes each have test/setup/fast-check.ts; extract a shared package
                      when a third package needs it
```

### C5. Hooks, hook runner, and journal

**`.kiro/hooks/test-core-on-save.json`**:

```json
{
  "version": "v1",
  "hooks": [
    {
      "name": "test-core-on-save",
      "description": "Run the @uninvited/core tests when the agent saves a .ts file under packages/core.",
      "trigger": "PostFileSave",
      "matcher": "packages[\\\\/]core[\\\\/].*\\.ts$",
      "action": { "type": "command", "command": "node scripts/hooks/run-core-tests.mjs" },
      "timeout": 120,
      "enabled": true
    }
  ]
}
```

The matcher is the regex `packages[\\/]core[\\/].*\.ts$` written as a JSON string, so every backslash is doubled. The regex is not anchored at the start, so it matches absolute and relative paths with either separator. It also matches `.d.ts` files and does not match `.tsx`, `.mts`, or `packages/core-utils/...`.

**`.kiro/hooks/kiro-journal.json`**:

```json
{
  "version": "v1",
  "hooks": [
    {
      "name": "kiro-journal",
      "description": "Before each spec task starts, ask the agent doing the task to write one journal entry file when it finishes.",
      "trigger": "PreTaskExec",
      "action": {
        "type": "agent",
        "prompt": "Journal step for this spec task. Do the task as usual. When you have finished it, create one new file in docs/kiro-journal/ named YYYY-MM-DD-<spec name>-<task id>.md with today's date, for example 2026-11-17-project-foundation-8.6.md. If that name is taken, add -2, -3, and so on. Do not edit docs/kiro-journal.md or any existing file in docs/kiro-journal/.\n\nFormat:\n## YYYY-MM-DD: <spec name> task <task id> <task title>\n- Kiro features: one line for each Kiro feature that helped in this task (specs, steering, hooks, MCP, property-based testing, powers) and how it helped.\n- PBT catches: each bug a property-based test caught, with the property name and the shrunk counterexample, or \"none\".\n- Notes: at most one optional line. If the task failed or stopped early, say so here.\n\nRules: never write secrets, tokens, keys, or API keys into the journal. Keep the entry under 12 lines."
      },
      "enabled": true
    }
  ]
}
```

There is no `matcher`, because task triggers ignore it, and no `timeout`, because agent actions ignore it.

The hook uses `PreTaskExec`, not `PostTaskExec`. An agent prompt from `PostTaskExec` reaches the coordinating agent, which has no file-writing tools, so each entry would need an extra agent run or would be skipped. `PreTaskExec` instructions reach the sub-agent that executes the task, which knows what happened and can write the entry. Up to five tasks run in parallel, so each entry is its own file. That stops parallel writes from overwriting each other.

**`scripts/hooks/run-core-tests.mjs`** (complete; it is short and Windows-sensitive):

```javascript
// Kiro PostFileSave hook: runs the @uninvited/core tests. Node built-ins only.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Constant command: nothing from stdin, the environment, or file paths is ever added to it.
const COMMAND = 'pnpm --filter @uninvited/core test';
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

const child = spawn(COMMAND, {
  cwd: repoRoot,
  // On Windows, pnpm is a .cmd shim. Since CVE-2024-27980, Node starts .cmd/.bat files
  // only through a shell. A single string (no args array) also avoids DEP0190.
  shell: true,
  stdio: ['ignore', 'inherit', 'inherit'],
  env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', NO_COLOR: '1' },
  windowsHide: true,
});

child.on('error', (error) => {
  console.error(`[run-core-tests] could not start "${COMMAND}": ${error.message}`);
  process.exitCode = 1;
});

child.on('close', (code, signal) => {
  if (signal !== null) console.error(`[run-core-tests] "${COMMAND}" was stopped by ${signal}`);
  process.exitCode = code ?? 1;
});
```

**`docs/kiro-journal.md`** outline:

```markdown
# Kiro journal

How Kiro features were used to build UnInvited for Kiroween 2026. The kiro-journal hook
(.kiro/hooks/kiro-journal.json) is a PreTaskExec hook: before each spec task starts, it tells the
agent doing the task to write an entry when the task finishes. Entries are files in
docs/kiro-journal/, one per task. Entry files are never edited after they are written.

Entry format:
    ## YYYY-MM-DD: <spec> task <id> <title>
    - Kiro features: <feature>: <how it helped>
    - PBT catches: <property>: <counterexample>, or none
    - Notes: <optional>

## <date>: project-foundation, Day 1 (tasks 1 to 6)
- Kiro features: design-first spec (design, then requirements, then tasks); steering files; the
  test-core-on-save hook running core tests on each save; this journal hook.
- PBT catches: none so far.
```

Entry files for tasks that start after task 6.3 are written through the hook, and task 13.1 checks them.

### C6. `@uninvited/spikes` (private, throwaway)

**Purpose**: Hold every experimental dependency and the code that produces the evidence for DR-1 to DR-3.

`package.json`:

```json
{
  "name": "@uninvited/spikes",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "spike": "node biscuit/cli.ts",
    "spike:vite": "vite build --config vite-check/vite.config.ts",
    "test": "vitest run",
    "typecheck": "tsc --noEmit -p tsconfig.json"
  },
  "dependencies": {
    "@biscuit-auth/biscuit-wasm": "0.6.0"
  },
  "devDependencies": {
    "@types/node": "catalog:",
    "fast-check": "catalog:",
    "typescript": "catalog:",
    "vitest": "catalog:"
  }
}
```

- The MCP SDK and `zod` are added by task 9.2, and `vite` and `vite-plugin-wasm` by task 8.5 (or `vite-plugin-wasm` earlier, in task 8.4, if the Vitest ladder needs it). All of them are exact pins.
- If DR-3 finds the WASM flag is needed, `spike` becomes `node --experimental-wasm-modules biscuit/cli.ts`.
- `spike` runs TypeScript directly with Node's built-in type stripping. This keeps a loader such as tsx out of the WASM-loading evidence, because the real gateway will also run on plain Node.

`tsconfig.json`:

```json
{
  "extends": "../tsconfig.base.json",
  "compilerOptions": {
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "types": ["node"]
  },
  "include": ["biscuit", "mcp", "vite-check", "test", "vitest.config.ts"]
}
```

Node's type stripping requires relative imports to name the `.ts` file, so spikes import `./scenario.ts`. `allowImportingTsExtensions`, which needs `noEmit`, makes tsc accept that.

`vitest.config.ts`:

```typescript
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['biscuit/**/*.test.ts', 'mcp/**/*.test.ts'],
    setupFiles: ['./test/setup/fast-check.ts'],
    // Only if the Vitest ladder needs it (option name per the installed Vitest major):
    // execArgv: ['--experimental-wasm-modules'],
  },
});
```

`test/setup/fast-check.ts` is a copy of the core setup file.

**`biscuit/scenario.ts`** (tentative; every call is checked against `module/biscuit.d.ts` before use):

```typescript
import { Biscuit, KeyPair, SignatureAlgorithm, authorizer, biscuit, block } from '@biscuit-auth/biscuit-wasm';
import type { PublicKey } from '@biscuit-auth/biscuit-wasm';

export const SERVER = 'crypt-files';
export const TOOL = 'read_file';
export const ROOT_PREFIX = '/case/';
export const CASE_PREFIX = '/case/42/';

export interface SpikeTokens {
  readonly rootPublicKey: PublicKey;
  readonly rootToken: Biscuit;        // authority block only
  readonly attenuatedToken: Biscuit;  // authority + /case/42/ check, after a base64 hand-off
}

export type AuthzOutcome =
  | { readonly verdict: 'ALLOW'; readonly policyIndex: number }
  | { readonly verdict: 'DENY'; readonly reason: 'logic' | 'error'; readonly detail: string };

export function createSpikeTokens(): SpikeTokens {
  const root = new KeyPair(SignatureAlgorithm.Ed25519);
  const rootToken = biscuit`right(${SERVER}, ${TOOL}, ${ROOT_PREFIX});`.build(root.getPrivateKey());
  const narrowed = rootToken.appendBlock(block`check if resource($path), $path.starts_with(${CASE_PREFIX});`);
  // Simulate handing the invitation to another agent: serialize, then verify the signatures.
  const attenuatedToken = Biscuit.fromBase64(narrowed.toBase64(), root.getPublicKey());
  return { rootPublicKey: root.getPublicKey(), rootToken, attenuatedToken };
}

/** Appends a block that claims a broader right. Used only to show that the claim is ignored. */
export function withForgedRight(token: Biscuit, prefix: string): Biscuit {
  return token.appendBlock(block`right(${SERVER}, ${TOOL}, ${prefix});`);
}

/** Fail-closed: never throws. Any thrown error becomes DENY, classified as logic or error. */
export function authorizeRead(token: Biscuit, path: string): AuthzOutcome {
  try {
    const policyIndex = authorizer`
      server(${SERVER});
      tool(${TOOL});
      resource(${path});
      allow if right($server, $tool, $prefix), server($server), tool($tool),
               resource($path), $path.starts_with($prefix);
      deny if true;
    `.buildAuthenticated(token).authorize();
    return { verdict: 'ALLOW', policyIndex };
  } catch (error: unknown) {
    return { verdict: 'DENY', reason: isLogicFailure(error) ? 'logic' : 'error', detail: describeError(error) };
  }
}

// Shape to confirm against real thrown values: Biscuit throws the Rust error deserialized from JSON.
function isLogicFailure(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'FailedLogic' in error;
}

function describeError(error: unknown): string {
  const text = error instanceof Error ? error.message : JSON.stringify(error);
  return text.length > 300 ? `${text.slice(0, 300)}...` : text;
}
```

**`biscuit/cli.ts`**:

```typescript
import { SERVER, TOOL, authorizeRead, createSpikeTokens } from './scenario.ts';

const cases = [
  { path: '/case/42/notes.md', expected: 'ALLOW' },
  { path: '/hr/salaries.csv', expected: 'DENY' },
] as const;

const { attenuatedToken } = createSpikeTokens();
let ok = true;
for (const { path, expected } of cases) {
  const outcome = authorizeRead(attenuatedToken, path);
  console.log(
    outcome.verdict === 'ALLOW'
      ? `ALLOW  ${SERVER}/${TOOL} ${path}`
      : `DENY   ${SERVER}/${TOOL} ${path}  (${outcome.reason}: ${outcome.detail})`,
  );
  ok &&= outcome.verdict === expected && (outcome.verdict === 'ALLOW' || outcome.reason === 'logic');
}
process.exitCode = ok ? 0 : 1;
```

The CLI prints verdicts and failure details only. It never prints a private key or a serialized token.

**`biscuit/biscuit.test.ts`** (example tests, Vitest): the attenuated token gives ALLOW for `/case/42/notes.md` and a logic DENY for `/hr/salaries.csv`; `withForgedRight(rootToken, '/')` still gives a logic DENY for `/hr/salaries.csv`. The required property file `scope.property.test.ts` (Property 4) and the optional files `widening.property.test.ts` (Property 5) and `injection.property.test.ts` (Property 6) reuse `scenario.ts`.

**`mcp/greet-server.ts`** (tentative v2 form; v1 alternatives in DR-2):

```typescript
import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

export function greetText(name: string): string {
  return `Hello, ${name}!`;
}

export function createGreetServer(): McpServer {
  const server = new McpServer({ name: 'spike-greet', version: '0.0.0' });
  server.registerTool(
    'greet',
    { description: 'Greets someone by name', inputSchema: z.object({ name: z.string().min(1) }) },
    async ({ name }) => ({ content: [{ type: 'text', text: greetText(name) }] }),
  );
  return server;
}
```

**`mcp/greet.test.ts`**:

```typescript
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { expect, it } from 'vitest';
import { createGreetServer } from './greet-server.ts';

it('lists and calls greet over an in-process transport', async () => {
  const server = createGreetServer();
  const client = new Client({ name: 'spike-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['greet']);
    const result = await client.callTool({ name: 'greet', arguments: { name: 'Ada' } });
    expect(result.content).toEqual([{ type: 'text', text: 'Hello, Ada!' }]);
  } finally {
    await client.close();
    await server.close();
  }
});
```

If v1 is chosen, the imports become `@modelcontextprotocol/sdk/server/mcp.js` (`McpServer`), `@modelcontextprotocol/sdk/client/index.js` (`Client`), and `@modelcontextprotocol/sdk/inMemory.js` (`InMemoryTransport`), with `zod` at the version range the 1.x SDK declares.

**`vite-check/`**: `index.html` loads `./main.ts`. `main.ts` imports `KeyPair` and `SignatureAlgorithm`, creates a key pair, and logs that biscuit-wasm loaded. `vite.config.ts` uses `vite-plugin-wasm`, `build.target: 'es2022'` (which allows the top-level await the plugin emits), and a `root` computed from `import.meta.url`. Output goes to `vite-check/dist/`, which is ignored.

**`EVIDENCE.md` files**: one per spike area. Each entry has an ID (E1, E2, ...), the date, the exact command, and an output excerpt. DRs link to entries by ID.

## Data Models

### Verdict and authorization outcome

```typescript
type Verdict = 'ALLOW' | 'DENY';

type AuthzOutcome =
  | { readonly verdict: 'ALLOW'; readonly policyIndex: number }
  | { readonly verdict: 'DENY'; readonly reason: 'logic' | 'error'; readonly detail: string };
```

**Validation rules**:
- `reason: 'logic'` means Biscuit evaluated the request and denied it (a failed check or the `deny if true` policy). `reason: 'error'` covers everything else: Datalog parse errors, WASM failures, and authorizer limit timeouts.
- The spike CLI and the tests treat `'error'` as a failure, so a broken policy cannot pass as a DENY.
- `detail` is at most about 300 characters and never contains key material.

### Kiro hook file

```typescript
// .kiro/hooks/<id>.json, per https://kiro.dev/docs/hooks/
interface HookFile {
  version: 'v1';
  hooks: HookDefinition[];
}

interface HookDefinition {
  name: string;
  description?: string;
  trigger: string;   // PascalCase ID, e.g. 'PostFileSave', 'PreTaskExec'
  matcher?: string;  // regex; for file triggers it is tested against the file path
  action: { type: 'command'; command: string } | { type: 'agent'; prompt: string };
  timeout?: number;  // seconds, default 60, 0 disables; ignored for agent actions
  enabled?: boolean; // default true
}
```

**Validation rules**:
- Each file parses as JSON, and `version` is `"v1"`.
- Trigger IDs match the IDE 1.0 trigger mapping table exactly.
- Regex backslashes are doubled in JSON.

### Steering front matter

```typescript
type SteeringFrontMatter =
  | { inclusion: 'always' }
  | { inclusion: 'fileMatch'; fileMatchPattern: string | string[] }
  | { inclusion: 'manual' }
  | { inclusion: 'auto'; name: string; description: string };
```

**Validation rules**: the front matter starts on line 1 between `---` lines. `product.md`, `tech.md`, and `security-invariants.md` use `always`. `testing.md` uses `fileMatch` with `"**/*.test.ts"`.

### Decision record (markdown in `tech.md`)

```markdown
### DR-<n>: <question>
- Status: Decided <YYYY-MM-DD>
- Decision: <one sentence>
- Reason: <one to three sentences>
- Evidence: `<command>` gave `<short excerpt>`; full log in spikes/<area>/EVIDENCE.md (E<k>)
- Consequences: <what later tasks must do, e.g. mcp.json args>
```

**Validation rules**: every DR has Decision, Reason, and Evidence. The evidence quotes a real command or test output from Day 1. DR-2 lists exact import specifiers. DR-3 lists the exact `node` arguments for future `mcp.json` entries (an empty list is a valid answer).

| DR | Question |
|---|---|
| DR-0 | Which pnpm version, and why pin it through `packageManager`? |
| DR-1 | Biscuit or macaroons? Includes the Vitest and Vite load results |
| DR-2 | MCP SDK v1 or v2, with exact import paths for the server, client, in-process transport, stdio server transport, and zod |
| DR-3 | Which Node flags are needed for plain Node, for Vitest, and for future `mcp.json` `args`? Does Node print experimental warnings, and on which stream? |
| DR-4 | Which Node version, and why? |

### Gateway survey row

```typescript
type Rating = 'Yes' | 'Partial' | 'No' | 'Unclear';

interface SurveyRow {
  product: string;            // Docker MCP Gateway, Microsoft mcp-gateway, ToolHive, Snyk Agent Scan
  summary: string;            // 15 words or fewer, paraphrased
  runtimeEnforcement: Rating; // sits in the call path and can block an individual tools/call
  toolPinning: Rating;        // records an approved tool definition and detects or blocks later changes
  delegation: Rating;         // lets one agent pass part of its authority to another agent
  narrowingTokens: Rating;    // capability tokens that holders can attenuate (Biscuit, macaroons, or similar)
  notes: string;              // one line for any rating that isn't obvious
  sources: string[];          // at least one URL; official docs or the repository first
}
```

**Validation rules**: every cell is filled. `Unclear` is used when the 30-minute box ends without an answer. Sources are linked inline. No passage of more than 30 consecutive words is copied from any source.

## Biscuit Datalog for the spike (tentative)

The sketch below is written in Biscuit Datalog and must be checked against the installed version's parser.

```datalog
// Block 0: authority block, signed with the root private key (the "host's invitation")
right("crypt-files", "read_file", "/case/");

// Block 1: attenuation appended by the delegating agent ("narrowing the invitation")
check if resource($path), $path.starts_with("/case/42/");

// Authorizer: built by the gateway for each request; request values are template parameters
server("crypt-files");
tool("read_file");
resource({path});
allow if right($server, $tool, $prefix), server($server), tool($tool),
         resource($path), $path.starts_with($prefix);
deny if true;   // explicit default deny
```

| Token | Request path | Block 1 check | `allow` policy | Expected |
|---|---|---|---|---|
| attenuated | `/case/42/notes.md` | passes | matches (`/case/`) | ALLOW |
| attenuated | `/hr/salaries.csv` | fails | no match, so `deny if true` | DENY (logic) |
| attenuated | `/case/7/a.md` | fails | matches | DENY (logic) |
| root | `/case/7/a.md` | none | matches | ALLOW |
| root | `/hr/salaries.csv` | none | no match | DENY (logic) |
| root plus forged block `right("crypt-files","read_file","/")` | `/hr/salaries.csv` | none | no match, because by default the authorizer trusts only facts from the authority block and itself | DENY (logic) |

Notes:
- **Why attenuation narrows:** every check in every block must pass, and a check can only remove requests.
- **Why forging fails:** authorizer rules and policies trust the authority block and the authorizer by default, not later blocks. The forged-right example test and Property 5 confirm this default.
- **Known gap:** `starts_with` compares strings, so `/case/42/../../hr/salaries.csv` passes it. Normalizing paths before policy checks (security invariant 2; Task 6, red-team S1) closes the gap. Day 1 generators avoid `..` and separators inside segments.
- **Parameter binding:** the implementer confirms in `module/biscuit.js` that the tagged templates bind `${value}` as Datalog parameters and do not splice text. That is the basis of security invariant 10.
- **Prefix boundary:** the trailing slash in `/case/42/` keeps `/case/420/x` out of scope.

## Key Functions with Formal Specifications

### `combineVerdicts(verdicts)`

```typescript
function combineVerdicts(verdicts: readonly Verdict[]): Verdict
```

**Preconditions:**
- `verdicts` is an array (possibly empty) whose elements are `'ALLOW'` or `'DENY'`.

**Postconditions:**
- Returns `'ALLOW'` if and only if `verdicts.length > 0` and no element is `'DENY'`.
- Does not mutate `verdicts`; has no side effects.

**Loop invariants:** none in the code. `every` keeps the invariant that all elements visited so far are `'ALLOW'`.

### `resolveNumRuns(raw)`

```typescript
function resolveNumRuns(raw: string | undefined): number
```

**Preconditions:**
- `raw` is the value of `process.env.FC_NUM_RUNS` (a string or `undefined`).

**Postconditions:**
- `undefined` or `''` returns 100.
- `raw` matching `^[1-9][0-9]*$` with `Number(raw) <= Number.MAX_SAFE_INTEGER` returns `Number(raw)`.
- Any other `raw` throws an `Error` whose message contains `FC_NUM_RUNS` and the rejected value.
- No side effects. The setup module, not this function, calls `fc.configureGlobal`.

### `run-core-tests.mjs` (script entry)

**Preconditions:**
- Node 24.11.1 or later; `pnpm` resolvable on the PATH (the Corepack shim on Windows).

**Postconditions:**
- Runs exactly `pnpm --filter @uninvited/core test` with the repo root as the working directory.
- The process exit code equals the child's exit code. It is 1 when the child cannot start or is stopped by a signal.
- No byte from stdin, the event JSON, or a file path reaches the shell command string.

### `createSpikeTokens()`

**Preconditions:**
- `@biscuit-auth/biscuit-wasm` has loaded (its WASM module is instantiated).

**Postconditions:**
- `rootToken` contains exactly the authority block with `right("crypt-files", "read_file", "/case/")`.
- `attenuatedToken` contains the authority block plus one block with the `/case/42/` check. It was reparsed from base64 with the root public key, so its signature chain is verified.
- No key or token is written to stdout, stderr, or disk.

### `authorizeRead(token, path)`

```typescript
function authorizeRead(token: Biscuit, path: string): AuthzOutcome
```

**Preconditions:**
- `token` is a verified `Biscuit`; `path` is any string.

**Postconditions:**
- Returns ALLOW if and only if the `allow` policy matches and every check in every token block passes.
- Never throws. Any thrown value becomes DENY, with `reason: 'logic'` exactly when the value is a Biscuit logic failure.
- `path` reaches Datalog only as a template parameter.

### `createGreetServer()`

**Postconditions:**
- Returns an MCP server with exactly one tool, `greet`, whose input schema requires a non-empty string `name`.
- Calling `greet` with `name` returns one text content item `Hello, <name>!`.

## Algorithmic Pseudocode

The procedures below are written as numbered steps and flowcharts because they are work procedures, not code.

### Tool check (task 1.1)

1. `node --version`: expect `v24.11.1`.
2. `git --version`: expect `git version 2.52.0`.
3. Write the root `package.json` with `packageManager` before any pnpm call.
4. `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'; pnpm --version` in `d:\Kiroween`: expect `10.34.9`.
5. If any step fails, report the tool and the error text to the user and stop. Do not install or upgrade global tools without asking: Node lives in `D:\Program Files\nodejs\`, which needs admin rights.

### Biscuit spike: decision procedure (75-minute box)

```mermaid
flowchart TD
  S(["t = 0: start the Biscuit box"]) --> R["npm view dist-tags; install exact version;<br/>read biscuit.d.ts and examples/node; write API notes (E1)"]
  R --> N1["pnpm spike on plain node, no flag (E2)"]
  N1 -->|"ALLOW and DENY"| V["Vitest ladder, 15 min or less (E3)"]
  N1 -->|"wasm load error"| N2["node --experimental-wasm-modules biscuit/cli.ts (E2)"]
  N2 -->|"ALLOW and DENY"| V
  N2 -->|"fails, before 60 min"| FIX["fix code from typings and error text"] --> N1
  N2 -->|"fails at 60 min"| M["macaroon fallback, 30 min box"]
  V --> W["Vite check, 15 min or less (E4)"]
  W --> D["DR-1 and DR-3 inputs ready"]
  M --> D
```

| Minute | Activity | Exit criterion |
|---|---|---|
| 0 to 15 | `npm view @biscuit-auth/biscuit-wasm dist-tags`; add the exact `latest` version; read `node_modules/@biscuit-auth/biscuit-wasm/module/biscuit.d.ts`, the template-tag code in `biscuit.js`, and the repository's `examples/node`; write the API notes | Notes list every call used, with the file it came from |
| 15 to 40 | Write `scenario.ts` and `cli.ts`; run without the flag, then with it if needed | Two lines printed and exit code 0 |
| 40 to 60 | Buffer for fixes | At 60 minutes without ALLOW and DENY on plain Node, switch to macaroons |
| 40 to 55 (normal path) | Vitest ladder | Biscuit tests pass, or are skipped with a DR-1 note |
| 55 to 75 (normal path) | Vite check | Build result recorded, or notes only |

If the macaroon fallback runs, the Biscuit box ends at 90 minutes and the MCP box shrinks to 30 minutes, so the spikes keep their 2-hour total. Optional tasks are dropped first.

### Vitest loading ladder

1. Default config: `pnpm --filter @uninvited/spikes test`. Vitest externalizes `node_modules` dependencies by default, so Node's own loader imports the `.wasm` file, the same way as the plain-Node run.
2. If plain Node needed the flag (DR-3), pass `--experimental-wasm-modules` to the Vitest workers through the installed major version's option for worker `execArgv`.
3. Inline the package and let Vite transform its WASM import: add `@biscuit-auth/biscuit-wasm` to Vitest's dependency-inlining option and add `vite-plugin-wasm` to the Vitest config's plugins. Check both option names against the Vitest 5 docs.
4. If all three fail, put `describe.skip` on the Biscuit Vitest suites with a comment naming DR-1, so `pnpm test` stays green. DR-1 then records that Tasks 6 and later must test Biscuit code with Node's built-in test runner (`node --test`, which loads Biscuit like the CLI does) plus fast-check, until the problem is fixed.

Each attempt's command and result go into `spikes/biscuit/EVIDENCE.md`.

### Vite check (15 minutes or less)

1. Create `vite-check/index.html`, `main.ts`, and `vite.config.ts`.
2. Run `pnpm --filter @uninvited/spikes spike:vite` once with the plugin line commented out. Record the error, which shows whether Vite 8 handles WASM ES module imports without a plugin.
3. Restore the plugin and run again. Record success or failure and the emitted `.wasm` asset.
4. If the build fails, record the error and the dashboard fallback: the dashboard asks the gateway's local HTTP API to perform token operations, so no WASM loads in the browser.
5. If the box runs out, write notes only: what was tried and what is still open.
6. A manual browser check (`vite preview`, then open the page) is optional and only done if time is left.

### Macaroon fallback (only if Biscuit fails on plain Node)

1. Shortlist macaroon libraries on npm. Keep only those whose latest release is less than 24 months old (`npm view <pkg> time.modified`) and that support first-party caveats in Node.
2. Recreate the scenario: a root macaroon with caveats `server = crypt-files`, `tool = read_file`, `path-prefix = /case/`; attenuate by adding `path-prefix = /case/42/`; the verifier requires every `path-prefix` caveat to prefix the request path.
3. Add `macaroon` to the spikes `tsconfig.json` `include` and `macaroon/**/*.test.ts` to the spikes `vitest.config.ts` `include`, so `pnpm -r typecheck` and `pnpm test` cover the fallback code.
4. Keep the CLI output contract (`ALLOW` and `DENY` lines, exit code 0) so `pnpm spike` keeps working.
5. DR-1 records the trade-off: macaroons use HMAC, so every verifier needs the root secret, while Biscuit needs only the public key.

### MCP SDK: decision procedure (45-minute box)

```mermaid
flowchart TD
  S(["t = 0: start the MCP box"]) --> V["npm view version and dist-tags for<br/>server, client, sdk (E1)"]
  V --> Q1{"server and client latest are 2.x<br/>with no pre-release suffix?"}
  Q1 -->|no| V1["choose v1"]
  Q1 -->|yes| Q2{"v2 docs describe an in-process<br/>client-server connection?"}
  Q2 -->|no| V1
  Q2 -->|yes| V2["choose v2"]
  V2 --> T2["greet server and test on v2 (E2)"]
  T2 -->|"passes before 30 min"| D["record DR-2"]
  T2 -->|"not passing at 30 min"| V1
  V1 --> T1["greet server and test on v1 InMemoryTransport (E2)"]
  T1 --> D
```

- "Documented" means the package README, the SDK documentation site, or an official example in the SDK repository describes the in-process connection. An export that only appears in the typings is recorded as weak evidence and does not count.
- The implementer checks `npm view @modelcontextprotocol/server readme` and the SDK repository docs for "InMemoryTransport" or "in-memory".

### Gateway survey method (30 minutes)

1. About 6 minutes per product (Docker MCP Gateway, Microsoft mcp-gateway, ToolHive, Snyk Agent Scan). Read the official docs or repository README first, then search them for proxy, pin, hash, rug pull, policy, delegation, token, attenuation, biscuit, and macaroon. For Snyk Agent Scan, confirm the rename from Invariant Labs' mcp-scan and whether a proxy mode exists.
2. Rate each dimension using the definitions in the SurveyRow model. Use `Unclear` when time runs out.
3. About 6 minutes: write the table in `product.md` and two to four sentences on where UnInvited differs, based only on the table cells.
4. Paraphrase. Never copy more than 30 consecutive words from a source. Link sources inline.

### Initial commit procedure

1. Run the Day 1 checks: `pnpm test`, `pnpm -r typecheck`, `pnpm spike`.
2. `git check-ignore -v .kiro/steering/product.md .kiro/hooks/kiro-journal.json` prints nothing and exits with code 1.
3. Before staging, write task 13.2's own journal entry file, so the commit includes it. Then run `git status --short` and review the list. No `.env*`, `*.key`, `*.pem`, `node_modules/`, or `dist/` entries may appear.
4. Stage by explicit path: `git add .editorconfig .gitattributes .gitignore .nvmrc LICENSE README.md package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json .github .kiro docs packages scripts spikes`.
5. `git commit -m "Day 1: project foundation, steering, hooks, spikes"`.
6. Verify with `git ls-files .kiro docs` (lists the steering files, hook files, spec, journal, and entry files) and `git remote` (prints nothing).
7. If the commit fails because `user.name` or `user.email` is missing, stop and ask the user. Never run `git config` to set them.
8. Report the LICENSE placeholder, note that CI runs only after a push, and ask the user for a GitHub remote URL. Do not add a remote or push.

## Windows Handling for Hooks

1. **No shell scripts.** Hook commands call `node <script>.mjs`. Node is on the PATH everywhere, and `.mjs` behaves the same on Windows and Linux.
2. **Spawning pnpm.** On Windows, `pnpm` resolves to `pnpm.CMD`, the Corepack shim. Since the April 2024 security releases for CVE-2024-27980, `child_process.spawn()` and `execFile()` refuse to start `.cmd` and `.bat` files unless `shell: true` is set; without it they throw `EINVAL`. The runner uses `spawn(COMMAND, { shell: true })`, which runs `cmd.exe /d /s /c "<COMMAND>"` on Windows and `/bin/sh -c "<COMMAND>"` elsewhere.
3. **One constant string.** Node 24 deprecates passing an args array together with `shell: true` (DEP0190), because the arguments are joined without escaping. A single constant string avoids the warning and makes it obvious that nothing is interpolated. The runner ignores the event JSON on stdin and does not use `{{filePath}}`.
4. **Working directory.** The runner computes the repo root from `import.meta.url`, so it works no matter where Kiro or a person starts it.
5. **Environment.** `COREPACK_ENABLE_DOWNLOAD_PROMPT=0` stops Corepack from waiting on a prompt. `NO_COLOR=1` keeps ANSI codes out of the hook output that Kiro shows.
6. **Input and output.** The child's stdin is `ignore`, so Vitest never waits for input. `vitest run` never enters watch mode. stdout and stderr are inherited, so the hook output shows the test results.
7. **Exit codes.** The runner forwards the child's exit code, and uses 1 if the child cannot start or is stopped by a signal. `PostFileSave` cannot block, so a failure shows up as hook output, not as a blocked save.
8. **Paths.** The matcher accepts `/` and `\`. Any path handling in scripts uses `node:path` and `node:url`.
9. **Timeout.** 120 seconds covers a cold Corepack and Vitest start on Windows. If the timeout stops the runner, Windows does not stop the grandchildren (`cmd.exe`, then pnpm, then Vitest). That is acceptable on Day 1 because the core tests take seconds.
10. **Manual check.** `node scripts/hooks/run-core-tests.mjs; $LASTEXITCODE` prints 0 when the tests pass. `$env:FC_NUM_RUNS = 'abc'; node scripts/hooks/run-core-tests.mjs; $LASTEXITCODE; Remove-Item Env:FC_NUM_RUNS` prints a non-zero code. This proves failures propagate without editing any test.

## Example Usage

```powershell
# Once per shell: never wait on Corepack prompts
$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'

pnpm --version        # 10.34.9, from packageManager
pnpm install
pnpm test             # vitest run in core and spikes
pnpm -r typecheck
pnpm spike
# ALLOW  crypt-files/read_file /case/42/notes.md
# DENY   crypt-files/read_file /hr/salaries.csv  (logic: ...)

# More property runs, then clean up
$env:FC_NUM_RUNS = '1000'; pnpm --filter @uninvited/core test; Remove-Item Env:FC_NUM_RUNS

# What the PostFileSave hook runs
node scripts/hooks/run-core-tests.mjs; $LASTEXITCODE

# Vite load check
pnpm --filter @uninvited/spikes spike:vite
```

```typescript
import { combineVerdicts } from '../src/index.js';

combineVerdicts([]);                 // 'DENY'  (default deny)
combineVerdicts(['ALLOW', 'ALLOW']); // 'ALLOW'
combineVerdicts(['ALLOW', 'DENY']);  // 'DENY'  ("UnInvited")
```

```typescript
import { authorizeRead, createSpikeTokens, withForgedRight } from './scenario.ts';

const { rootToken, attenuatedToken } = createSpikeTokens();
authorizeRead(attenuatedToken, '/case/42/notes.md');                    // { verdict: 'ALLOW', policyIndex: 0 }
authorizeRead(attenuatedToken, '/hr/salaries.csv');                     // { verdict: 'DENY', reason: 'logic', ... }
authorizeRead(withForgedRight(rootToken, '/'), '/hr/salaries.csv');     // { verdict: 'DENY', reason: 'logic', ... }
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system: a formal statement about what the system should do. Properties connect human-readable specifications to machine-verifiable correctness guarantees.*

Properties 1 and 4 are required. Property 1 is the one sample property the plan asks for. Property 4 is the only required test of Requirements 12.10 and 12.11 and the main Day 1 check of risk R11 (Biscuit's default time limit) over many authorizations. Properties 2, 3, 5, and 6 are optional test tasks. Each property test carries a tag comment such as `// Feature: project-foundation, Property 1: Deny-overrides with default deny`.

### Property 1: Deny-overrides with default deny

For any list of verdicts, including the empty list, `combineVerdicts` returns `'ALLOW'` if and only if the list is non-empty and contains no `'DENY'`.

**Validates: Requirements 5.3, 5.4, 5.5**

### Property 2: Run count round trip

For any positive safe integer n, `resolveNumRuns(String(n))` returns n.

**Validates: Requirements 6.2**

### Property 3: Non-canonical run counts are rejected

For any positive integer n and any non-canonical spelling s of n (a leading `+` or `-`, leading zeros, surrounding whitespace, a decimal part, exponent notation, or hex notation), `resolveNumRuns(s)` throws an error whose message contains `FC_NUM_RUNS` and the rejected value.

**Validates: Requirements 6.3**

### Property 4: Attenuation narrows the spike invitation to /case/42/

For any Safe_Relative_Path r and any case id c other than `42`, the attenuated token allows `/case/42/r` and returns a logic DENY for `/hr/r` and `/case/c/r`, while the root token allows `/case/42/r` and `/case/c/r` and returns a logic DENY for `/hr/r`.

**Validates: Requirements 12.2, 12.3, 12.10, 12.11**

### Property 5: Appended blocks cannot add authority

For any forged prefix q and any Safe_Relative_Path r, appending a block that asserts `right("crypt-files", "read_file", q)` to the root token leaves `/hr/r` with a logic DENY.

**Validates: Requirements 12.12**

### Property 6: Request values cannot inject Datalog

For any path string p, including strings with quotes, parentheses, semicolons, comment markers, and Datalog keywords, `authorizeRead(attenuatedToken, p)` returns ALLOW or a logic DENY (never `reason: 'error'`), and returns ALLOW only if p starts with `/case/42/`.

**Validates: Requirements 12.4, 12.13**

**Generators**:
- Safe segments match `^[A-Za-z0-9_-]{1,12}(\.[A-Za-z0-9]{1,4})?$`. They never equal `.` or `..` and never contain `/`, `\`, or `%`. A Safe_Relative_Path has 1 to 4 segments joined by `/`.
- Case ids match `^[0-9]{1,4}$` and exclude `42`, so `420`, `4`, and `042` are covered.
- Forged prefixes are `/`, `/hr/`, or `/` followed by safe segments and a trailing `/`.
- Property 6 strings mix arbitrary unicode text with fragments such as `"`, `)`, `;`, `//`, `$x`, and `allow if true`. Half of them start with `/case/42/`, so the ALLOW branch is exercised.
- Property 3 mutations are applied to `String(n)`: prefix `+`, `-`, `0`, or a space; suffix a space, `.0`, or `e0`; or the hex form `0x...`.

## Error Handling

### E1: pnpm fails to launch or reports the wrong version

**Condition**: `pnpm --version` fails (for example, a missing `bin/pnpm.cjs`) or prints something other than `10.34.9`.
**Response**: Stop. Check that the root `package.json` exists with the pin and that the shell's working directory is inside `d:\Kiroween`.
**Recovery**: Try `corepack pnpm@10.34.9 --version`. If that also fails, report to the user and ask before any global install.

### E2: A required tool is missing

**Condition**: `node` or `git` is not found or fails to start.
**Response**: Report the tool name and the error text; stop.
**Recovery**: The user decides how to install it. The implementer never writes to `D:\Program Files\nodejs\`.

### E3: Biscuit fails to load in plain Node

**Condition**: `pnpm spike` fails with a `.wasm` loading error such as `ERR_UNKNOWN_FILE_EXTENSION`.
**Response**: Retry with `--experimental-wasm-modules` and record both runs (E2 in the evidence log).
**Recovery**: Fix the code against the typings until minute 60, then switch to the macaroon fallback.

### E4: Biscuit fails to load under Vitest

**Condition**: The Biscuit Vitest suite fails at import time.
**Response**: Work down the Vitest loading ladder, recording each attempt.
**Recovery**: Skip the suite with a DR-1 reference and record the `node --test` plan for Tasks 6 and later.

### E5: The Vite build fails

**Condition**: `spike:vite` fails even with `vite-plugin-wasm`.
**Response**: Record the error text in DR-1.
**Recovery**: Plan the dashboard to call the gateway's local HTTP API for token operations.

### E6: Biscuit authorization throws a non-logic error

**Condition**: `authorizeRead` returns `reason: 'error'`, for example from a Datalog parse error or an authorizer time-limit error.
**Response**: The CLI exits with code 1 and the tests fail with the error detail.
**Recovery**: Fix the Datalog against the installed parser. For time-limit errors on a cold start, use `authorizeWithLimits` with a larger time budget and record that in DR-1.

### E7: MCP v2 does not work within its box

**Condition**: The v2 test is not passing 30 minutes into the MCP box, or v2 has no documented in-process connection.
**Response**: Switch to v1 with `InMemoryTransport`.
**Recovery**: DR-2 records why v2 was rejected and what to re-check in a later task.

### E8: Invalid FC_NUM_RUNS

**Condition**: `FC_NUM_RUNS` is set to a non-canonical value.
**Response**: The setup file throws, and every test file in the package fails with a message naming `FC_NUM_RUNS` and the value.
**Recovery**: Unset the variable (`Remove-Item Env:FC_NUM_RUNS`) or set a positive integer.

### E9: The hook runner fails

**Condition**: pnpm cannot start, the child is stopped by a signal, or the hook times out.
**Response**: The runner prints a message naming the command and exits with code 1. The hook output shows the error.
**Recovery**: Run `node scripts/hooks/run-core-tests.mjs` by hand to see the full output. After a timeout, check Task Manager for leftover `node` processes.

### E10: Typecheck errors from third-party typings

**Condition**: tsc reports errors involving Biscuit or MCP types, such as the duplicate `AuthorizerBuilder`.
**Response**: Keep `skipLibCheck`. Avoid naming the conflicting type and use inference instead.
**Recovery**: If a type cannot be resolved under NodeNext, add a local declaration shim in `spikes/` only and record it in `tech.md`.

### E11: pnpm blocks a dependency's build script

**Condition**: `pnpm install` warns about ignored build scripts. pnpm 10 does not run dependency lifecycle scripts by default.
**Response**: Check whether the package works without its script.
**Recovery**: Only if it is required, allow that one package in `pnpm-workspace.yaml` (`onlyBuiltDependencies`) and record why.

### E12: `.kiro` is ignored

**Condition**: `git check-ignore -v` reports a rule that matches a path under `.kiro/`.
**Response**: If the rule is in the repo's `.gitignore`, remove it.
**Recovery**: If the rule comes from a global excludes file, stop and ask the user. That file is outside the repo, and git config must not be changed.

### E13: The commit fails

**Condition**: `git commit` exits with a non-zero code.
**Response**: If `user.name` or `user.email` is missing, stop and ask the user. For any other error, report the message.
**Recovery**: Retry after the user resolves it. Never amend, reset, or change git config.

## Testing Strategy

### Unit testing approach

Vitest example tests cover specific behavior and edge cases:
- `combineVerdicts`: the empty list, all-ALLOW, and mixed lists.
- `resolveNumRuns`: the default, a valid value, the invalid spellings listed in C2, and the global configuration taking effect.
- Biscuit spike: ALLOW for `/case/42/notes.md`, logic DENY for `/hr/salaries.csv`, and logic DENY after a forged right.
- MCP spike: `listTools` returns `greet`, and `callTool` returns `Hello, Ada!`.
- Hook matcher (optional, `node --test`): Windows and POSIX paths, absolute and relative paths, `.ts` and `.d.ts` match; `.tsx`, `.mts`, `.js`, and `packages/core-utils/x.ts` don't.

### Property-based testing approach

**Property test library**: fast-check 4.x inside Vitest test cases (`fc.assert(fc.property(...))`).

- The run count comes from `FC_NUM_RUNS`: 100 by default, 200 in CI. Every property runs at least 100 times unless someone sets a lower value on purpose.
- Each property test carries the tag comment `// Feature: project-foundation, Property <n>: <title>`, and its title starts with `Property <n>:`.
- Properties 1 and 4 are required: Property 1 because the plan asks for one sample property, and Property 4 because it is the main Day 1 check of risk R11 over many authorizations. Properties 2, 3, 5, and 6 are optional.
- Biscuit tokens are created once per test file. Each run creates one authorizer per checked path.
- Properties 4 to 6 need Biscuit to load under Vitest. If the Vitest ladder ends in a skip, they are skipped with the rest of the Biscuit suite.

### Smoke checks (run by hand, once)

| Check | Command | Expected |
|---|---|---|
| Toolchain | `node --version`, `git --version`, `pnpm --version` | v24.11.1, 2.52.0, 10.34.9 |
| `.kiro` tracked | `git check-ignore -v .kiro/steering/product.md` | no output, exit code 1 |
| Spike CLI | `pnpm spike` | ALLOW and DENY lines, exit code 0 |
| Hook runner | `node scripts/hooks/run-core-tests.mjs` | exit code 0; non-zero with `FC_NUM_RUNS=abc` |
| Hook fires | the agent saves a `.ts` file under `packages/core` | hook output shows the core test run |
| Vite | `pnpm --filter @uninvited/spikes spike:vite` | build result recorded |
| Commit | `git ls-files .kiro docs/kiro-journal.md`, `git remote` | files listed; no remote |

### Integration testing approach

The MCP hello-world test is an in-process integration test of the SDK's client, server, and transport. CI on `ubuntu-latest` is the cross-platform integration check, and it runs once the user pushes. Steering content, the survey, and the decision records are checked by reading them, not by automated tests.

## Performance Considerations

- The hook adds pnpm and Vitest startup, a few seconds on Windows, to every agent save of a core `.ts` file. The 120-second timeout leaves a wide margin.
- Property tests on trivial functions finish in milliseconds. Biscuit properties create one authorizer per checked path. Property 4 checks 6 paths per run, so 100 runs mean about 600 authorizations, each expected to take a millisecond or two.
- Biscuit's default authorizer limits include a short time budget (1 ms in the 0.4 guide). A cold WASM start under Vitest on Windows could exceed it. E6 covers that case.

## Security Considerations

- **Secrets:** `.gitignore` covers `.env*`, `*.key`, `*.pem`, and `.uninvited/`. Spike keys are generated in memory for each run and never printed or written. Spike output contains verdicts and error details only.
- **Hook runner:** a constant command string; no input from stdin, the environment, or file paths reaches the shell.
- **Journal hook:** the prompt forbids secrets and limits the journal step to creating one new entry file per task.
- **CI:** `contents: read` only; `--frozen-lockfile` installs exactly what was reviewed. SHA-pinning the actions is a possible later hardening step.
- **Git:** local commit only; no remote, no push, no git config changes. Files are staged by explicit path after a `git status` review.
- **Datalog:** request values are bound as template parameters (invariant 10). The string-prefix gap is documented for Task 6.
- **Supply chain:** pre-1.0 and security-relevant packages (`@biscuit-auth/biscuit-wasm`, the MCP SDK) are pinned exactly. pnpm 10's default refusal to run dependency build scripts stays on.

## Risks and Fallbacks

| ID | Risk | Detection | Fallback |
|---|---|---|---|
| R1 | Corepack launches the wrong pnpm | `pnpm --version` is not 10.34.9 | Pin before the first pnpm call; `corepack pnpm@10.34.9`; ask before any global install |
| R2 | Biscuit WASM does not load in plain Node 24.11.1 | `pnpm spike` fails with a `.wasm` error | `--experimental-wasm-modules`; at minute 60, the macaroon fallback |
| R3 | Biscuit does not load under Vitest | The suite fails at import | Vitest ladder (worker flag, inline plus plugin); else skip, and Tasks 6+ use `node --test` with fast-check |
| R4 | Biscuit does not bundle with Vite 8 | `spike:vite` fails | The dashboard uses the gateway HTTP API for token work |
| R5 | Biscuit 0.6.0 API differs from the docs | Typecheck or runtime errors | Follow `biscuit.d.ts`; record the real calls in `tech.md` |
| R6 | Third-party typings break typecheck | tsc errors in `.d.ts` or on imports | `skipLibCheck`; type inference; a local shim in `spikes/` only |
| R7 | MCP v2 lacks a documented in-process transport, or its test stalls | Docs check, or the 30-minute mark | v1 with `InMemoryTransport` |
| R8 | TypeScript 7 is incompatible with a dependency's typings or a config option | tsc errors that TypeScript 6 would not report | Pin `typescript` 6.x in the catalog and record why |
| R9 | Vitest 5 or Vite 8 option names differ from the sketches | Config errors | Read the installed major's docs; pin Vitest 4 if blocked |
| R10 | Node type stripping misbehaves for `spike` | `node biscuit/cli.ts` fails before reaching Biscuit | Run with `tsx` and record that the loader was added |
| R11 | Biscuit's default time limit makes authorizations flaky | Intermittent `reason: 'error'` | `authorizeWithLimits` with a larger time budget |
| R12 | The hook never fires, or Kiro passes paths in an unexpected form | No hook output after a core save | Check the matcher with the optional matcher test; check Kiro's hook panel; adjust the regex |
| R13 | A global excludes file ignores `.kiro` | `git check-ignore -v` | Ask the user; never change git config |
| R14 | CRLF line endings slip into the repo | git warnings when staging | `.gitattributes` with `eol=lf`; `.editorconfig`; `git add --renormalize .` before the commit |
| R15 | Day 1 runs over 5 hours | Time boxes | Drop optional tasks first; the Vite check can shrink to notes; the survey uses `Unclear` |
| R16 | GitHub Actions majors change, or `pnpm/action-setup` stops reading `packageManager` | Releases pages at implementation time; the first CI run after push | Use the documented inputs of the current major; CI failures do not block Day 1 |
| R17 | GitHub misdetects the license | The repo page after push | Keep the MIT body unchanged; only the copyright line differs |

## Time Budget

| Block | Tasks | Minutes |
|---|---|---|
| Tool check and root scaffold | 1 | 30 |
| Core package and tests | 2 | 25 |
| CI workflow | 3 | 10 |
| Checkpoint | 4 | 5 |
| Steering files | 5 | 25 |
| Hooks, runner, journal, checkpoint | 6, 7 | 25 |
| Biscuit spike, including the Vitest and Vite checks | 8 | 75 |
| Property 4 (attenuation scope) | 8.6 | 10 |
| MCP SDK spike | 9 | 45 |
| Checkpoint | 10 | 5 |
| Decision records | 11 | 15 |
| Gateway survey | 12 | 30 |
| Final checks and commit | 13 | 10 |
| **Total** | | **310** |

The spikes total 120 minutes and the survey 30 minutes. Property 4's 10 minutes sit outside the spike boxes. Optional tasks only fit if their block has time left.

## Dependencies

| Package | Where | Kind | Version policy | License |
|---|---|---|---|---|
| typescript | core, spikes | dev | catalog, exact (7.0.2 at spec time) | Apache-2.0 |
| vitest | core, spikes | dev | catalog, exact (5.1.0) | MIT |
| fast-check | core, spikes | dev | catalog, exact (4.10.2) | MIT |
| @types/node | core, spikes | dev | catalog, exact latest 24.x (24.19.2) | MIT |
| @biscuit-auth/biscuit-wasm | spikes | runtime | exact (0.6.0) | Apache-2.0 |
| @modelcontextprotocol/server and client (v2) | spikes | runtime | exact (2.4.0), if DR-2 picks v2 | Apache-2.0 |
| @modelcontextprotocol/sdk (v1) | spikes | runtime | exact (1.32.2), if DR-2 picks v1 | MIT |
| zod | spikes | runtime | the range the chosen SDK requires (v2: ^4.2.0) | MIT |
| vite | spikes | dev | exact; the major Vitest uses (8.x) | MIT |
| vite-plugin-wasm | spikes | dev | exact (3.6.0) | MIT |
| macaroon library | spikes | runtime | exact; only if the fallback runs | checked at selection |

Tools and services: Node 24.11.1 (local), Corepack 0.34.2, pnpm 10.34.9, git 2.52.0, PowerShell 7, and the GitHub Actions `actions/checkout`, `pnpm/action-setup`, and `actions/setup-node`. Kiro features used: design-first specs, steering, hooks, and property-based testing. MCP servers and powers come in later tasks.
