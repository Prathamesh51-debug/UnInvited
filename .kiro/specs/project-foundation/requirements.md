# Requirements Document

## Introduction

This document states the requirements for Day 1 (Task 1) of UnInvited, an MCP security gateway built for the Kiroween 2026 hackathon. The requirements are derived from `design.md` in this spec directory.

By the end of Day 1 the repository has a pnpm workspace pinned to pnpm 10.34.9, the `@uninvited/core` package with Vitest and fast-check, a GitHub Actions workflow, four Kiro steering files, two Kiro hooks, a Kiro journal, time-boxed risk spikes for Biscuit and the MCP TypeScript SDK, decision records with evidence, a short survey of existing MCP gateways, and one local git commit.

The work runs on Windows with PowerShell 7 and fits in about 5 hours: the spikes are time-boxed to 2 hours and the survey to 30 minutes. Out of scope: fingerprinting, demo MCP servers, the gateway, `uninvited.config.json`, `.kiro/settings/mcp.json`, the dashboard (beyond the Vite load check), the Kiro Power, deployment, adding a git remote, and pushing.

## Glossary

- **Implementer**: The Kiro agent or the developer executing the tasks in `tasks.md`.
- **Repo_Root**: The git repository root and pnpm workspace root, `d:\Kiroween`.
- **Repository**: The git repository at the Repo_Root, including its working tree and commits.
- **Toolchain**: Node 24.11.1, Corepack 0.34.2 with its pnpm shims, pnpm 10.34.9, and git 2.52.0 on the development machine.
- **Tool_Check**: The first Day 1 step, which records the version of each Toolchain program.
- **Root_Manifest**: The `package.json` file at the Repo_Root.
- **Workspace_Config**: The `pnpm-workspace.yaml` file at the Repo_Root.
- **Base_TSConfig**: The `tsconfig.base.json` file at the Repo_Root, extended by every package's `tsconfig.json`.
- **Node_Version_File**: The `.nvmrc` file at the Repo_Root.
- **Editor_Config**: The `.editorconfig` file at the Repo_Root.
- **Git_Attributes**: The `.gitattributes` file at the Repo_Root.
- **Ignore_File**: The `.gitignore` file at the Repo_Root.
- **License_File**: The `LICENSE` file at the Repo_Root.
- **Readme**: The `README.md` file at the Repo_Root.
- **Core_Package**: The workspace package at `packages/core`, named `@uninvited/core`.
- **Verdict**: The TypeScript type `'ALLOW' | 'DENY'`. A DENY is what the UI calls "UnInvited".
- **Verdict_Combiner**: The `combineVerdicts` function exported by the Core_Package.
- **Core_Test_Suite**: The Vitest test files under `packages/core/test`.
- **FC_NUM_RUNS**: The environment variable that sets how many times each fast-check property runs.
- **NumRuns_Resolver**: The `resolveNumRuns` function and the Vitest setup file (`test/setup/fast-check.ts`) that applies its result to fast-check's global configuration.
- **CI_Workflow**: The GitHub Actions workflow file `.github/workflows/ci.yml`.
- **Steering_Set**: The four Kiro steering files in `.kiro/steering/`: `product.md`, `tech.md`, `security-invariants.md`, and `testing.md`.
- **Product_Steering**: `.kiro/steering/product.md`.
- **Tech_Steering**: `.kiro/steering/tech.md`.
- **Security_Steering**: `.kiro/steering/security-invariants.md`.
- **Testing_Steering**: `.kiro/steering/testing.md`.
- **Core_Test_Hook**: The Kiro hook file `.kiro/hooks/test-core-on-save.json`.
- **Hook_Runner**: The Node script `scripts/hooks/run-core-tests.mjs` that the Core_Test_Hook runs.
- **Journal_Hook**: The Kiro hook file `.kiro/hooks/kiro-journal.json`.
- **Kiro_Journal**: The file `docs/kiro-journal.md`, which holds the journal header and the Day 1 summary entry.
- **Journal_Entry**: One file in `docs/kiro-journal/`, written by the agent that executed one spec task.
- **Spikes_Package**: The private workspace package at `spikes/`, named `@uninvited/spikes`, which holds all Day 1 experiments.
- **Evidence_Log**: The `EVIDENCE.md` files under `spikes/` (one per spike area) that hold commands and their output.
- **Invitation**: A Biscuit capability token, as the product UI names it.
- **Attenuation**: Appending a block to an Invitation that adds checks and can only remove permissions.
- **Root_Token**: The spike Invitation whose authority block grants `right("crypt-files", "read_file", "/case/")`.
- **Attenuated_Token**: The Root_Token plus one appended block that checks that the resource starts with `/case/42/`, after a base64 round trip verified with the root public key.
- **Biscuit_Scenario**: The module `spikes/biscuit/scenario.ts`, which creates the spike tokens and authorizes requests.
- **Spike_CLI**: The script `spikes/biscuit/cli.ts`, run by `pnpm spike`.
- **Biscuit_Test_Suite**: The Vitest tests under `spikes/biscuit/`.
- **Logic_Denial**: A DENY outcome whose reason is `logic`, meaning Biscuit evaluated the request and refused it, as opposed to a parse, load, or limit error.
- **Safe_Segment**: A path segment matching `^[A-Za-z0-9_-]{1,12}(\.[A-Za-z0-9]{1,4})?$`. A Safe_Segment never equals `.` or `..` and never contains `/`, `\`, or `%`.
- **Safe_Relative_Path**: One to four Safe_Segments joined by `/`.
- **Vite_Check**: The minimal Vite build under `spikes/vite-check/` that imports Biscuit.
- **Macaroon_Spike**: The fallback scenario built with a macaroon library, used only if Biscuit fails in plain Node.
- **MCP_Spike**: The MCP SDK experiment under `spikes/mcp/`.
- **Greet_Server**: The MCP server in `spikes/mcp/greet-server.ts` with the single tool `greet`.
- **MCP_Test**: The Vitest test `spikes/mcp/greet.test.ts`.
- **In_Process_Transport**: An MCP transport that connects a client and a server inside one Node process, such as `InMemoryTransport`.
- **Decision_Record**: A section in the Tech_Steering, numbered DR-0 to DR-4, that states a decision, its reason, its evidence, and its date.
- **Gateway_Survey**: The comparison of existing MCP gateways stored in the Product_Steering.
- **Initial_Commit**: The first local git commit on branch `main`.

## Requirements

### Requirement 1: Toolchain check and pnpm pin

**User Story:** As the solo developer, I want the toolchain checked and pnpm pinned before any other work, so that every later command runs with known tool versions.

#### Acceptance Criteria

1. WHEN Day 1 work starts, THE Implementer SHALL write the Root_Manifest with `"packageManager": "pnpm@10.34.9"` before running any pnpm command in the Repo_Root.
2. WHEN the Tool_Check runs, THE Implementer SHALL run `node --version`, `git --version`, and `pnpm --version` in the Repo_Root with `COREPACK_ENABLE_DOWNLOAD_PROMPT=0` set, and record the three outputs.
3. WHEN `pnpm --version` runs in the Repo_Root, THE Toolchain SHALL print `10.34.9`.
4. IF a Toolchain program is missing or fails to start, THEN THE Implementer SHALL report the program name and the error text to the user and stop before installing or upgrading any global tool.

### Requirement 2: Root workspace scaffold

**User Story:** As the solo developer, I want a pinned, strict monorepo scaffold, so that every package builds and tests the same way on Windows and in CI.

#### Acceptance Criteria

1. THE Root_Manifest SHALL declare `"private": true`, `"type": "module"`, `"license": "MIT"`, and `"engines": { "node": ">=24.11.1" }`.
2. THE Root_Manifest SHALL define a `test` script that runs the `test` script of every workspace package, a `typecheck` script that runs `pnpm -r typecheck`, and a `spike` script that runs `pnpm --filter @uninvited/spikes spike`.
3. THE Workspace_Config SHALL list the package globs `packages/*`, `apps/*`, and `spikes`.
4. THE Workspace_Config SHALL define a catalog with exact versions of `typescript`, `vitest`, `fast-check`, and `@types/node`, which the Core_Package and the Spikes_Package reference with the `catalog:` protocol.
5. THE Base_TSConfig SHALL set `strict: true`, `target: "ES2022"`, `module: "NodeNext"`, `moduleResolution: "NodeNext"`, `noUncheckedIndexedAccess: true`, `verbatimModuleSyntax: true`, `erasableSyntaxOnly: true`, `skipLibCheck: true`, and `types: []`.
6. THE Node_Version_File SHALL contain `24`.
7. THE Editor_Config SHALL set `charset = utf-8`, `end_of_line = lf`, and `insert_final_newline = true` for all files, and THE Git_Attributes SHALL set `* text=auto eol=lf` and mark `*.wasm` as binary.

### Requirement 3: Ignore rules

**User Story:** As the solo developer, I want secrets and build output ignored while `.kiro/` stays tracked, so that the public repo leaks nothing and still meets the hackathon rule.

#### Acceptance Criteria

1. THE Ignore_File SHALL ignore `node_modules/`, `dist/`, `coverage/`, `.env*`, `*.key`, `*.pem`, and `.uninvited/`.
2. WHEN `git check-ignore` runs on any file under `.kiro/`, THE Repository SHALL report the file as not ignored, with exit code 1.
3. IF `git check-ignore -v` reports a rule from outside the Repository that ignores a path under `.kiro/`, THEN THE Implementer SHALL stop and ask the user, leaving git configuration unchanged.

### Requirement 4: License and README

**User Story:** As the solo developer, I want an OSI license that GitHub detects and a README stub, so that the public repo meets the hackathon rules from the first commit.

#### Acceptance Criteria

1. THE License_File SHALL contain the MIT License body unchanged from the SPDX template, with the copyright line `Copyright (c) 2026 <COPYRIGHT HOLDER>`.
2. WHEN the Implementer reports the Day 1 results, THE Implementer SHALL flag the `<COPYRIGHT HOLDER>` placeholder as needing the user's chosen copyright holder before the repo goes public.
3. THE Readme SHALL contain the project name "UnInvited", a one-line pitch, and a "Status" section that states the Day 1 progress, that the gateway is not functional yet, and the Node 24.11.1 and pnpm 10.34.9 requirements.

### Requirement 5: Core package and verdict combination

**User Story:** As the solo developer, I want `@uninvited/core` set up with a trivial default-deny export, so that the test toolchain is proven before real security code arrives.

#### Acceptance Criteria

1. THE Core_Package SHALL be named `@uninvited/core`, be private, use `"type": "module"`, and define the scripts `test` as `vitest run` and `typecheck` as `tsc --noEmit -p tsconfig.json`.
2. THE Core_Package SHALL export the Verdict type and the Verdict_Combiner from `src/index.ts`.
3. WHEN the Verdict_Combiner receives an empty list, THE Verdict_Combiner SHALL return `'DENY'`.
4. WHEN the Verdict_Combiner receives a non-empty list in which every element is `'ALLOW'`, THE Verdict_Combiner SHALL return `'ALLOW'`.
5. WHEN the Verdict_Combiner receives a list that contains at least one `'DENY'`, THE Verdict_Combiner SHALL return `'DENY'`.
6. THE Core_Test_Suite SHALL contain at least one example-based unit test and at least one fast-check property test of the Verdict_Combiner.

### Requirement 6: Property run count from FC_NUM_RUNS

**User Story:** As the solo developer, I want the property run count controlled by one environment variable, so that I can run quick local checks and deeper CI runs without editing tests.

#### Acceptance Criteria

1. WHILE FC_NUM_RUNS is unset or empty, THE NumRuns_Resolver SHALL configure fast-check to run each property 100 times.
2. WHEN FC_NUM_RUNS holds a canonical positive decimal integer n, matching `^[1-9][0-9]*$` with n no greater than `Number.MAX_SAFE_INTEGER`, THE NumRuns_Resolver SHALL configure fast-check to run each property n times.
3. IF FC_NUM_RUNS holds any other value, THEN THE NumRuns_Resolver SHALL throw an error whose message names FC_NUM_RUNS and quotes the rejected value.
4. THE NumRuns_Resolver SHALL apply the run count through fast-check's global configuration from a Vitest setup file, so that individual property tests leave `numRuns` unset.

### Requirement 7: Continuous integration

**User Story:** As the solo developer, I want CI that installs, typechecks, and tests exactly what is committed, so that the public repo shows a passing build once I push.

#### Acceptance Criteria

1. THE CI_Workflow SHALL run on pushes to `main` and on pull requests.
2. THE CI_Workflow SHALL grant the job only the `contents: read` permission.
3. THE CI_Workflow SHALL run on `ubuntu-latest` and execute, in this order: checkout, `pnpm/action-setup` without a `version` input, `actions/setup-node` with `node-version-file: .nvmrc` and `cache: pnpm`, `pnpm install --frozen-lockfile`, `pnpm -r typecheck`, and `pnpm test`.
4. THE CI_Workflow SHALL set FC_NUM_RUNS to `200` for the `pnpm test` step.
5. WHEN the Implementer writes the CI_Workflow, THE Implementer SHALL use the latest major version tag of each action as shown on the action's GitHub releases page that day, and list the tags in the Tech_Steering.

### Requirement 8: Steering files

**User Story:** As the solo developer, I want Kiro steering files that carry the product, stack, security, and testing rules, so that every Kiro interaction follows them without my repeating them.

#### Acceptance Criteria

1. THE Steering_Set SHALL consist of `product.md`, `tech.md`, and `security-invariants.md` with the front matter `inclusion: always`, and `testing.md` with the front matter `inclusion: fileMatch` and `fileMatchPattern: "**/*.test.ts"`, with each front matter block starting on the first line of its file.
2. THE Product_Steering SHALL contain the pitch, the six-row glossary (invitation, host's invitation, narrowing the invitation, "UnInvited", "Not who you invited", rooms in a house), the main new idea, a gateway survey section, and a non-goals section.
3. THE Tech_Steering SHALL contain sections for the stack, packages and versions, import paths, repository layout, commands, conventions, Windows rules, CI, and Decision_Records.
4. THE Security_Steering SHALL state default deny for unmapped tools, unapproved tools, and unknown MCP methods; normalization of resource paths before any policy check, rejecting `..`, encoded separators, and non-absolute paths; session-bound tokens; and proxying of only tool traffic and `notifications/tools/list_changed`.
5. THE Security_Steering SHALL state that code and logs contain no secrets, that root keys live in `~/.uninvited/` with owner-only permissions, that the user's LLM API key is never logged or sent to any server, that local HTTP listens on 127.0.0.1 only and validates the `Host` and `Origin` headers, and that the PreToolUse hook guards `write` only and never claims to protect `shell`.
6. THE Testing_Steering SHALL state the Vitest and fast-check conventions, FC_NUM_RUNS and its default, the property IDs P1 (narrowing), P2 (fingerprint), P3 (gateway model test), and NORM (normalization), and that P3 runs in-process with an in-memory transport.
7. THE Steering_Set SHALL contain no secrets, tokens, or keys.

### Requirement 9: Core test hook

**User Story:** As the solo developer, I want the core tests to run whenever the agent saves a core TypeScript file, so that regressions show up immediately.

#### Acceptance Criteria

1. THE Core_Test_Hook SHALL contain `"version": "v1"` and one enabled hook with the trigger `PostFileSave`, an action of type `command` with the command `node scripts/hooks/run-core-tests.mjs`, and a timeout of 120 seconds.
2. THE Core_Test_Hook matcher SHALL equal the regex `packages[\\/]core[\\/].*\.ts$` after JSON decoding.
3. WHEN the Core_Test_Hook matcher is tested against the path of a `.ts` file under `packages/core`, written with `/` or `\` separators, THE Core_Test_Hook matcher SHALL match.
4. WHEN the Core_Test_Hook matcher is tested against a path outside `packages/core`, including `packages/core-utils/`, or a path that does not end in `.ts`, including `.tsx` and `.mts` files, THE Core_Test_Hook matcher SHALL report no match.

### Requirement 10: Hook runner on Windows

**User Story:** As the solo developer on Windows, I want the hook command to start pnpm reliably and report the real test result, so that the hook works on my machine and cannot be abused.

#### Acceptance Criteria

1. WHEN the Hook_Runner runs, THE Hook_Runner SHALL execute `pnpm --filter @uninvited/core test` with the Repo_Root as the working directory, whatever the caller's working directory is.
2. THE Hook_Runner SHALL start the command through the platform shell (`shell: true`) as one constant string, with no argument array and no value taken from stdin, the environment, or a file path.
3. THE Hook_Runner SHALL set `COREPACK_ENABLE_DOWNLOAD_PROMPT=0` and `NO_COLOR=1` in the child process environment and give the child process no stdin.
4. WHEN the test command exits with an exit code, THE Hook_Runner SHALL exit with the same exit code.
5. IF the test command cannot start or is stopped by a signal, THEN THE Hook_Runner SHALL print a message naming the command to stderr and exit with code 1.

### Requirement 11: Kiro journal

**User Story:** As the solo developer, I want a journal that records how Kiro helped after every spec task, so that I can show the judges how deeply Kiro was used.

#### Acceptance Criteria

1. THE Journal_Hook SHALL contain `"version": "v1"` and one enabled hook with the trigger `PreTaskExec`, an action of type `agent`, and no matcher.
2. THE Journal_Hook prompt SHALL instruct the agent that executes a spec task to create, when the task finishes, one Journal_Entry named `YYYY-MM-DD-<spec name>-<task id>.md` that names the spec task, lists the Kiro features that helped, and lists each bug a property-based test caught with its counterexample, or "none".
3. THE Journal_Hook prompt SHALL instruct the agent to add a numeric suffix when the entry file name is taken, to leave the Kiro_Journal and every existing Journal_Entry unchanged, and to write no secrets, tokens, keys, or API keys.
4. THE Kiro_Journal SHALL begin with a header that explains the journal's purpose, the entry format, and the `docs/kiro-journal/` folder, followed by a Day 1 summary entry.

### Requirement 12: Biscuit spike scenario

**User Story:** As the solo developer, I want a minimal Biscuit attenuation scenario that runs in plain Node, so that I know the token library works before I build the core on it.

#### Acceptance Criteria

1. WHEN the Biscuit spike starts, THE Implementer SHALL add `@biscuit-auth/biscuit-wasm` to the Spikes_Package at the exact version that `npm view` reports as `latest` that day, then read the installed `.d.ts` typings and the repository's `examples/node` code, and record each API call used, with its source file, in the Evidence_Log before writing Biscuit_Scenario code.
2. WHEN the Biscuit_Scenario creates tokens, THE Biscuit_Scenario SHALL generate an Ed25519 key pair and create the Root_Token, whose authority block contains `right("crypt-files", "read_file", "/case/")`.
3. WHEN the Biscuit_Scenario creates tokens, THE Biscuit_Scenario SHALL derive the Attenuated_Token by appending a block with the check `check if resource($path), $path.starts_with("/case/42/")`, serializing the result to base64, and parsing the base64 back with the root public key.
4. THE Biscuit_Scenario authorizer SHALL receive request values only as template parameters and SHALL end its policies with `deny if true`.
5. IF authorization throws, THEN THE Biscuit_Scenario SHALL return DENY with the reason `logic` when the thrown value is a Biscuit logic failure and the reason `error` otherwise.
6. WHEN the Spike_CLI authorizes `crypt-files`/`read_file` on `/case/42/notes.md` with the Attenuated_Token, THE Spike_CLI SHALL print a line that starts with `ALLOW`.
7. WHEN the Spike_CLI authorizes `crypt-files`/`read_file` on `/hr/salaries.csv` with the Attenuated_Token, THE Spike_CLI SHALL print a line that starts with `DENY` and includes the denial reason and detail.
8. THE Spike_CLI SHALL exit with code 0 if and only if the `/case/42/notes.md` outcome is ALLOW and the `/hr/salaries.csv` outcome is a Logic_Denial.
9. THE Spike_CLI SHALL print no private key and no serialized token.
10. THE Biscuit_Scenario SHALL allow every request for `/case/42/` followed by a Safe_Relative_Path, and return a Logic_Denial for every request for `/hr/` or for `/case/<id>/` with `<id>` other than `42` followed by a Safe_Relative_Path, when given the Attenuated_Token.
11. THE Biscuit_Scenario SHALL allow every request for `/case/<id>/` followed by a Safe_Relative_Path and return a Logic_Denial for every request for `/hr/` followed by a Safe_Relative_Path, when given the Root_Token.
12. THE Biscuit_Scenario SHALL return a Logic_Denial for every request for `/hr/` followed by a Safe_Relative_Path when given a token formed by appending to the Root_Token a block that asserts `right("crypt-files", "read_file", <prefix>)` for any prefix.
13. THE Biscuit_Scenario SHALL return either ALLOW or a Logic_Denial for every request path string, including strings that contain Datalog syntax such as quotes, parentheses, and semicolons, when given the Attenuated_Token, and SHALL return ALLOW only when the path starts with `/case/42/`.

### Requirement 13: Biscuit loading in Node, Vitest, and Vite

**User Story:** As the solo developer, I want to know how Biscuit loads in plain Node, Vitest, and Vite, so that later tasks and the future `mcp.json` use the right flags and tools.

#### Acceptance Criteria

1. WHEN the Implementer checks the Node flags, THE Implementer SHALL run the Spike_CLI on Node 24.11.1 without `--experimental-wasm-modules` first, run the Spike_CLI with the flag only if the first run fails, and record both commands and outputs in the Evidence_Log.
2. THE Biscuit_Test_Suite SHALL contain Vitest example tests asserting ALLOW for `/case/42/notes.md` and a Logic_Denial for `/hr/salaries.csv` with the Attenuated_Token.
3. THE Biscuit_Test_Suite SHALL contain a Vitest example test asserting that the Root_Token with an appended block asserting `right("crypt-files", "read_file", "/")` still yields a Logic_Denial for `/hr/salaries.csv`.
4. IF the Biscuit_Test_Suite cannot load Biscuit with the default Vitest configuration, THEN THE Implementer SHALL try, in order, passing the WASM flag to the Vitest workers and inlining the package with `vite-plugin-wasm`, and record each attempt in the Evidence_Log.
5. IF no attempt loads Biscuit under Vitest, THEN THE Implementer SHALL mark the Biscuit_Test_Suite as skipped with a comment naming DR-1, so that `pnpm test` passes.
6. WHEN the Vite_Check runs, THE Implementer SHALL build the Vite_Check entry once without and once with `vite-plugin-wasm`, and record each result, including any error text, in DR-1.

### Requirement 14: Spike time boxes and macaroon fallback

**User Story:** As the solo developer with a 5-hour day, I want hard time boxes and a fallback, so that a stuck spike cannot take over the day.

#### Acceptance Criteria

1. THE Implementer SHALL limit the Biscuit spike, including the Vitest and Vite checks, to 75 minutes and the MCP_Spike to 45 minutes, or to 90 and 30 minutes when the Macaroon_Spike runs.
2. IF the Spike_CLI has not printed ALLOW and DENY on plain Node 60 minutes after the Biscuit spike starts, THEN THE Implementer SHALL stop the Biscuit work and run the Macaroon_Spike.
3. WHERE the Macaroon_Spike runs, THE Implementer SHALL select a macaroon library from npm whose latest release is less than 24 months old and that supports first-party caveats in Node.
4. WHERE the Macaroon_Spike runs, THE Macaroon_Spike SHALL reproduce the root, attenuate, and authorize scenario through `pnpm spike` with the same output lines and exit codes as the Spike_CLI.
5. WHERE the Macaroon_Spike is not needed, THE Implementer SHALL record "not needed" and the reason in DR-1.

### Requirement 15: MCP SDK spike

**User Story:** As the solo developer, I want a hello-world MCP server and client running in one process under Vitest, so that the gateway model test (P3) can later run in-process.

#### Acceptance Criteria

1. WHEN the MCP_Spike starts, THE Implementer SHALL record the output of `npm view <package> version` and `npm view <package> dist-tags` for `@modelcontextprotocol/server`, `@modelcontextprotocol/client`, and `@modelcontextprotocol/sdk` in the Evidence_Log.
2. WHERE the latest versions of `@modelcontextprotocol/server` and `@modelcontextprotocol/client` are 2.x releases without a pre-release suffix and the v2 package README, documentation site, or official examples describe an In_Process_Transport, THE Implementer SHALL select SDK v2.
3. IF either v2 condition fails, or the v2 MCP_Test is not passing 30 minutes after the MCP_Spike starts, THEN THE Implementer SHALL use SDK v1 (`@modelcontextprotocol/sdk`) with its in-memory transport and record the reason in DR-2.
4. THE Greet_Server SHALL register exactly one tool, `greet`, which takes a non-empty string `name` and returns one text content item `Hello, <name>!`.
5. WHEN the MCP_Test connects a client to the Greet_Server through the In_Process_Transport, THE MCP_Test SHALL assert that `listTools` returns only `greet` and that calling `greet` with the name `Ada` returns `Hello, Ada!`.
6. WHEN the MCP_Test finishes, THE MCP_Test SHALL close the client and the server, including when an assertion fails.

### Requirement 16: Dependency isolation

**User Story:** As the solo developer, I want experimental dependencies kept out of the core library, so that `@uninvited/core` never depends on spike code by accident.

#### Acceptance Criteria

1. THE Spikes_Package SHALL be private and SHALL hold every Biscuit, macaroon, MCP SDK, zod, vite, and vite-plugin-wasm dependency in the Repository.
2. THE Root_Manifest SHALL declare no `dependencies` and no `devDependencies`.
3. THE Core_Package SHALL declare no runtime `dependencies` and only `typescript`, `vitest`, `fast-check`, and `@types/node` as devDependencies.
4. THE Core_Package source and test files SHALL import nothing from the Spikes_Package or from any Spikes_Package dependency.

### Requirement 17: Decision records

**User Story:** As the solo developer, I want each Day 1 decision written down with its evidence, so that later tasks and the judges can see why the stack is what it is.

#### Acceptance Criteria

1. THE Tech_Steering SHALL contain the Decision_Records DR-0 (pnpm pin), DR-1 (Biscuit or macaroons), DR-2 (MCP SDK major version and import paths), DR-3 (required Node flags), and DR-4 (Node version).
2. THE Tech_Steering SHALL give each Decision_Record a decision, a reason, a date, and evidence that quotes a short excerpt of a Day 1 command or test output and names the Evidence_Log entry holding the full output.
3. THE DR-2 Decision_Record SHALL list the exact import specifiers for the MCP server class, the client class, the In_Process_Transport, the stdio server transport, and zod.
4. THE DR-3 Decision_Record SHALL list the exact `node` arguments that future `.kiro/settings/mcp.json` entries need (an empty list when none are needed), the Vitest worker flags in use, and whether Node prints experimental warnings and on which output stream.
5. THE DR-4 Decision_Record SHALL state the Node version used, the LTS status of Node 24 and Node 26 on the day of the decision, and the reason for the choice.
6. THE Tech_Steering SHALL list the exact installed version of every direct dependency, matching `pnpm-lock.yaml`.

### Requirement 18: Gateway survey

**User Story:** As the solo developer, I want a short, sourced comparison with existing MCP gateways, so that the product steering states clearly where UnInvited differs.

#### Acceptance Criteria

1. THE Gateway_Survey SHALL cover Docker MCP Gateway, Microsoft mcp-gateway, ToolHive, and Snyk Agent Scan (formerly mcp-scan from Invariant Labs), including whether Snyk Agent Scan has a proxy mode.
2. THE Gateway_Survey SHALL rate runtime enforcement, tool pinning, delegation, and narrowing tokens for each product as Yes, Partial, No, or Unclear, using the definitions in the design's SurveyRow model.
3. THE Product_Steering SHALL contain the Gateway_Survey as a table with at least one source URL per product, followed by a note on where UnInvited differs that relies only on the table's findings.
4. THE Gateway_Survey SHALL paraphrase its sources and quote no more than 30 consecutive words from any single source.
5. IF a rating is not found within the 30-minute survey box, THEN THE Implementer SHALL mark the rating `Unclear` and end the survey at 30 minutes.

### Requirement 19: Initial commit

**User Story:** As the solo developer, I want one clean local commit that includes `.kiro/`, so that the repo is ready to push once I choose a remote.

#### Acceptance Criteria

1. WHEN the Day 1 completion checks pass, THE Implementer SHALL create one local commit on `main` that includes `.kiro/` (specs, steering, and hooks), `docs/` (the Kiro_Journal and every Journal_Entry), the root files, `packages/`, `scripts/`, `spikes/`, `pnpm-lock.yaml`, and `.github/`.
2. THE Implementer SHALL stage files by explicit path and review `git status` to confirm that no `.env*`, `*.key`, `*.pem`, `node_modules/`, or `dist/` entry is staged.
3. THE Implementer SHALL leave git configuration unchanged, create no git remote, and push nothing.
4. IF the commit fails because `user.name` or `user.email` is not set, THEN THE Implementer SHALL stop and ask the user.
5. WHEN the commit succeeds, THE Implementer SHALL ask the user for a GitHub remote URL before any push.

### Requirement 20: Day 1 completion checks

**User Story:** As the solo developer, I want explicit completion checks, so that I know Day 1 is done before I commit.

#### Acceptance Criteria

1. WHEN `pnpm test` runs in the Repo_Root, THE Repository SHALL exit with code 0 with the core unit tests, the core property test, the MCP_Test, and the Biscuit_Test_Suite passing, unless the Biscuit_Test_Suite was skipped under Requirement 13.5.
2. WHEN `pnpm -r typecheck` runs in the Repo_Root, THE Repository SHALL exit with code 0.
3. WHEN `pnpm spike` runs in the Repo_Root, THE Repository SHALL print an `ALLOW` line and a `DENY` line and exit with code 0.
4. WHEN `git ls-files .kiro/steering .kiro/hooks docs` runs after the Initial_Commit, THE Repository SHALL list the four steering files, the two hook files, the Kiro_Journal, and a Journal_Entry for each spec task that started after the Journal_Hook was written.
