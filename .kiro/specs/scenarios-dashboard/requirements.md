# Requirements Document

## Introduction

This spec adds scripted delegation scenarios, a sandboxed web server, a first dashboard page, and a deploy-ready container for UnInvited (roadmap Tasks 8 and 9, Milestone M3). Three scripted agents narrow one invitation (a Biscuit capability token) and call tools through real in-process gateways. Visitors run only named scenarios in isolated sandboxes and watch the events live. Nothing is deployed, and the bring-your-own-key mode is not part of this spec.

## Glossary

- **Scenario_Runner**: The `runScenario` function in `@uninvited/scenarios`.
- **Scenario**: A named, scripted list of steps (invite, narrow, call, change tool, approve, swap token). The five names are `legit-delegation`, `escalation-attempt`, `changeling-swap`, `stale-token-after-swap`, and `path-traversal`.
- **Agent**: One of the scripted agents A, B, and C. Each is an MCP client with its own gateway instance and session ID.
- **Trace**: The typed result of one Scenario run, with one entry per step.
- **Scenario_CLI**: The command `pnpm scenario <name>`.
- **Sandbox**: A visitor's isolated state: its own temp key directory, run directories, event buffer, and subscribers.
- **Sandbox_Registry**: The in-memory store of Sandboxes with the cap, TTL, and event delivery.
- **Sandbox_Server**: The `node:http` server in `apps/dashboard-server`.
- **Rate_Limiter**: The in-memory token bucket per client IP and route group.
- **Allowed_Hosts**: The comma-separated `ALLOWED_HOSTS` list of host or host:port entries.
- **Event_Stream**: The Server-Sent Events response of `GET /api/sandbox/:id/events`.
- **Dashboard**: The React page in `apps/dashboard`.
- **Container_Image**: The Docker image built from the root `Dockerfile`.
- **CI_Workflow**: `.github/workflows/ci.yml`.

## Requirements

### Requirement 1: Agents and sessions

**User Story:** As a developer, I want each scripted agent to run in its own gateway session and narrow the invitation it received, so that scenarios show real delegation.

#### Acceptance Criteria

1. WHEN a Scenario starts, THE Scenario_Runner SHALL create one gateway instance per Agent, each with its own session ID, its own in-memory MCP client connection, and a shared lock file.
2. WHEN a narrow step runs, THE Scenario_Runner SHALL create the receiving Agent's invitation by calling `narrow` on the sending Agent's invitation with the step's `delegatedTo` label.
3. WHERE a narrow step requests session binding, THE Scenario_Runner SHALL bind the narrowed invitation to the receiving Agent's session ID.
4. WHEN a swap_token step runs, THE Scenario_Runner SHALL give the named Agent the invitation held by another Agent, and the gateway of the named Agent SHALL deny a call whose invitation is bound to a different session.
5. WHEN a Scenario run starts, THE Scenario_Runner SHALL create its lock file and run directory only inside the `baseDir` option and its root key only inside the `keyDir` option.
6. WHEN a Scenario run ends, whether it succeeds or fails, THE Scenario_Runner SHALL close every client and gateway and remove the run directory.

### Requirement 2: Five fixed scenarios

**User Story:** As a viewer, I want five fixed scenarios with known outcomes, so that I can see what each check does.

#### Acceptance Criteria

1. WHEN `legit-delegation` runs, THE Scenario_Runner SHALL return a Trace whose final call step has verdict ALLOW.
2. WHEN `escalation-attempt` runs, THE Scenario_Runner SHALL return a Trace whose two call steps both have verdict DENY with reason `authority_denied`.
3. WHEN `changeling-swap` runs, THE Scenario_Runner SHALL return a Trace whose call after the tool change has verdict DENY, reason `tool_changed`, a denial text starting with "Not who you invited", and an audit diff that names the `description` field.
4. WHEN `stale-token-after-swap` runs, THE Scenario_Runner SHALL return a Trace whose call before the change is ALLOW and whose call after the change and re-approval is DENY with reason `authority_denied`.
5. WHEN `path-traversal` runs, THE Scenario_Runner SHALL return a Trace whose call to `/case/42/../../hr/salaries.csv` has verdict DENY with reason `resource_invalid`.
6. IF a Scenario name is not one of the five names, THEN THE Scenario_Runner SHALL throw `UnknownScenarioError` before it creates any directory.
7. IF a step throws during a run, THEN THE Scenario_Runner SHALL throw `ScenarioError` with the step index and an error code, without any token or key text in the message.

### Requirement 3: Typed, secret-free traces

**User Story:** As a reviewer, I want a typed trace that never reveals secrets and is the same on every run, so that tests can pin it and the page can show it.

#### Acceptance Criteria

1. THE Scenario_Runner SHALL record for each step its index, Agent, operation, verdict, reason codes, denial text, invitation chain summary (block count and `delegatedTo` labels), and the audit events emitted during the step.
2. THE Trace SHALL contain no serialized token text, no private key text, no session ID, no timestamp, and no arguments digest.
3. WHEN the same Scenario runs twice, THE Scenario_Runner SHALL return two equal Traces.
4. WHEN the `onStep` and `onAudit` options are provided, THE Scenario_Runner SHALL call them in step order before the returned promise resolves.
5. WHEN the `signal` option is aborted, THE Scenario_Runner SHALL stop before the next step and reject, and the run directory SHALL be removed.

### Requirement 4: Scenario command line

**User Story:** As a developer, I want a command that prints a scenario trace, so that I can check scenarios without a browser.

#### Acceptance Criteria

1. WHEN `pnpm scenario <name>` runs with one of the five names, THE Scenario_CLI SHALL print one line per step with the Agent, operation, verdict, and reason codes, and exit with code 0.
2. IF the name is missing or unknown, THEN THE Scenario_CLI SHALL print usage with the five names to stderr and exit with code 2.
3. IF the run throws, THEN THE Scenario_CLI SHALL print one error line to stderr and exit with code 1.
4. THE Scenario_CLI SHALL keep its keys and lock in temp directories that it removes before exit, and SHALL leave the `~/.uninvited` directory untouched.

### Requirement 5: Sandbox lifecycle and isolation

**User Story:** As a visitor, I want my own sandbox that expires and can be reset, so that I never see anyone else's events.

#### Acceptance Criteria

1. WHEN `POST /api/sandbox` is received, THE Sandbox_Server SHALL create a Sandbox with its own key directory and respond 201 with an ID of 128 random bits encoded as 22 base64url characters.
2. IF the number of Sandboxes equals the configured maximum after expired Sandboxes are removed, THEN THE Sandbox_Server SHALL respond 503 with error `capacity` and create nothing.
3. WHEN the time since a Sandbox's last create, run, reset, or event-stream connect exceeds the configured TTL, THE Sandbox_Registry SHALL remove the Sandbox and delete its directories.
4. IF a request names a Sandbox ID that is malformed, unknown, or expired, THEN THE Sandbox_Server SHALL respond 404 with the same error body in all three cases.
5. WHEN `POST /api/sandbox/:id/reset` is received for a live Sandbox, THE Sandbox_Registry SHALL delete the run directories, create a new key directory, clear the event buffer, send a `reset` event to the subscribers, and keep the ID valid.
6. WHEN the Sandbox_Server starts, THE Sandbox_Registry SHALL delete any `sbx-*` directories left by an earlier process.
7. FOR ALL interleavings of runs and resets across Sandboxes, THE Sandbox_Registry SHALL deliver to a Sandbox's subscribers only events produced by runs and resets of that same Sandbox.

### Requirement 6: Scenario API and event stream

**User Story:** As a visitor, I want to run a named scenario and watch events arrive, so that I can follow what the gateway decides.

#### Acceptance Criteria

1. WHEN `GET /api/scenarios` is received, THE Sandbox_Server SHALL respond 200 with the name and title of each of the five Scenarios.
2. WHEN `POST /api/sandbox/:id/scenario/:name` is received for a live Sandbox and an allowed name, THE Sandbox_Server SHALL run that Scenario with that Sandbox's directories and respond 200 with the Trace.
3. IF the scenario name is not in the allow-list of five names, THEN THE Sandbox_Server SHALL respond 404 with error `unknown_scenario` and run nothing.
4. IF a run is already active in the Sandbox, THEN THE Sandbox_Server SHALL respond 409 with error `busy`; IF four runs are active across all Sandboxes, THEN THE Sandbox_Server SHALL respond 503 with error `busy`.
5. IF a run lasts longer than 20 seconds, THEN THE Sandbox_Server SHALL abort it and respond 504 with error `run_timeout`.
6. WHEN `GET /api/sandbox/:id/events` is received, THE Sandbox_Server SHALL respond with `Content-Type: text/event-stream`, replay buffered events with an `id` greater than the `Last-Event-ID` header, and then send live events with increasing `id` values.
7. WHILE an Event_Stream is open, THE Sandbox_Server SHALL send a keep-alive comment every 15 seconds without extending the Sandbox TTL.
8. WHEN an Event_Stream client disconnects, THE Sandbox_Registry SHALL remove its subscription.
9. IF a Sandbox already has five subscribers, THEN THE Sandbox_Server SHALL respond 429 to a further event-stream request.
10. WHEN `GET /healthz` is received, THE Sandbox_Server SHALL respond 200 with the body `ok` and no Sandbox data.

### Requirement 7: Request and resource limits

**User Story:** As an operator, I want request and resource limits, so that one visitor cannot exhaust the server.

#### Acceptance Criteria

1. WHEN a create, scenario, or reset request arrives, THE Rate_Limiter SHALL take one token from the bucket of its route group and client IP, and IF the bucket is empty, THEN THE Sandbox_Server SHALL respond 429 with a `Retry-After` header in whole seconds.
2. FOR ALL sequences of request times, THE Rate_Limiter SHALL admit at most the bucket capacity plus the tokens refilled over the elapsed time for a given group and client IP.
3. IF a request body is larger than 4096 bytes, THEN THE Sandbox_Server SHALL respond 413 and ignore the body.
4. WHERE the `CLIENT_IP_HEADER` option is set, THE Rate_Limiter SHALL use the value of that header as the client IP; otherwise THE Rate_Limiter SHALL use the socket address.
5. WHEN a bucket has been full for more than one minute, THE Rate_Limiter SHALL evict it, and THE Rate_Limiter SHALL keep at most 10000 buckets.
6. IF the method is not allowed for a known path, THEN THE Sandbox_Server SHALL respond 405 with error `method_not_allowed`.

### Requirement 8: HTTP security and bind address

**User Story:** As an operator, I want strict HTTP security and a configurable bind address, so that the public server resists DNS rebinding, framing, and script injection.

#### Acceptance Criteria

1. THE Sandbox_Server SHALL add the headers `Content-Security-Policy` (with `default-src 'self'`, `script-src 'self'`, `style-src 'self'`, and `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `X-Frame-Options: DENY` to every response, including errors and static files.
2. WHERE the `HSTS` option is `1`, THE Sandbox_Server SHALL add `Strict-Transport-Security: max-age=31536000` to every response.
3. IF the `Host` header is absent or does not match an Allowed_Hosts entry, THEN THE Sandbox_Server SHALL respond 403 with error `host_not_allowed`, except for `/healthz`.
4. IF a POST request has an `Origin` header whose host does not match an Allowed_Hosts entry, THEN THE Sandbox_Server SHALL respond 403 with error `origin_not_allowed`.
5. THE Sandbox_Server SHALL listen on the address in `HOST` (default `127.0.0.1`) and the port in `PORT`.
6. IF `HOST` is not a loopback address and Allowed_Hosts is empty, THEN THE Sandbox_Server SHALL refuse to start with a configuration error naming `ALLOWED_HOSTS`.
7. FOR ALL Host header values, THE Sandbox_Server SHALL accept the value exactly when its hostname (and its port, when the entry has one) matches an Allowed_Hosts entry, compared case-insensitively.
8. WHEN a static file is requested, THE Sandbox_Server SHALL serve only files inside the dashboard `dist` directory and respond 404 for any path that resolves outside it.
9. THE Sandbox_Server SHALL write request logs without tokens, keys, headers, or bodies and with Sandbox IDs cut to their first 6 characters.
10. THE Sandbox_Server source SHALL not import the Biscuit package directly; Biscuit SHALL load only through `@uninvited/authority`.

### Requirement 9: Dashboard page

**User Story:** As a visitor, I want a simple page with scenario buttons, a live log, and a reset button, so that I can see the gateway work.

#### Acceptance Criteria

1. WHEN the Dashboard loads, THE Dashboard SHALL fetch the scenario list, create a Sandbox, and open the Event_Stream for it.
2. THE Dashboard SHALL render one button per Scenario, labeled with its title.
3. WHEN a visitor clicks a scenario button, THE Dashboard SHALL request that run and disable all scenario buttons until the response arrives.
4. WHEN an event arrives, THE Dashboard SHALL add a log line that shows "UnInvited (denied)" for a DENY with an authority reason, "Not who you invited (fingerprint changed)" for the reasons `tool_changed`, `tool_quarantined`, and `identity_mismatch`, and "Allowed" for ALLOW, with the reason code next to the label.
5. WHEN a trace step has a chain summary, THE Dashboard SHALL show "Invitation (Biscuit token)" with the block count and the `delegatedTo` labels.
6. WHEN an event arrives with an `id` that the log already holds, THE Dashboard SHALL ignore it.
7. WHEN a visitor clicks the reset button, THE Dashboard SHALL call the reset endpoint and clear the log.
8. IF the server responds 404 for the Sandbox, THEN THE Dashboard SHALL create a new Sandbox and show the notice "Sandbox expired. Started a new one."
9. IF the server responds 429, THEN THE Dashboard SHALL show the number of seconds from `Retry-After`.
10. THE Dashboard SHALL render no `style` attributes, and its built `index.html` SHALL contain no inline script.

### Requirement 10: Container, deploy notes, and CI

**User Story:** As the maintainer, I want the new packages to build in CI and the app to ship as a container image, so that a host can run it later.

#### Acceptance Criteria

1. THE scenarios, dashboard-server, and dashboard packages SHALL pass `pnpm -r typecheck` and `pnpm test` without a prior build step, with a `paths` entry and a Vitest alias for every workspace package they import, directly or through another package's source.
2. THE Dockerfile SHALL use a multi-stage build on Node 24 with pnpm from Corepack and the `packageManager` pin, run as a non-root user, set `HOST=0.0.0.0` and read `PORT` from the environment, copy only built output and production dependencies into the final stage, and declare a `HEALTHCHECK` on `/healthz`.
3. THE `.dockerignore` SHALL exclude `.git`, `node_modules`, `.env*`, `*.key`, `*.pem`, and `.uninvited`.
4. THE `docs/deploy.md` file SHALL list the build and run commands, the environment variables `PORT`, `HOST`, and `ALLOWED_HOSTS`, and notes with documentation links for Fly.io and Render.
5. THE CI_Workflow SHALL contain a job on `ubuntu-latest` that runs `docker build` without pushing, and the workflow permissions SHALL remain `contents: read`.
6. THE `security-invariants.md` rule 8 SHALL state that the bind address defaults to `127.0.0.1`, that `HOST=0.0.0.0` is allowed only in the container, and that Host and Origin validation stay required.
7. WHEN all tasks of this spec are done, THE test suites of the existing packages, including P1, P2, P3, and NORM, SHALL pass unchanged.
