# UnInvited defensive audit

Reviewed the UnInvited source and Kiro `judge-ready` and `kiro-task-invitations` handoffs. The scope was local defensive code review and regression testing with synthetic inputs. Manual acceptance in the Kiro IDE is tracked separately.

The first pass fixed twelve findings. The follow-up addresses the remaining six software findings below. The terminal verifier mints a temporary signed invitation and checks the same read request without and then with the matching session.

## Cycle 1 — ten review areas

1. **One-command setup.** Fixed the advertised Node version check, propagation of a custom key directory into Kiro’s MCP entry, and replacement of the saved invitation. The old file stays in place until its replacement has owner-only access.
2. **Signed session walkthrough.** Added an optional setup session, paired minting with the same Kiro session setting, and added a local terminal verifier. The verifier uses temporary signing keys and reports denial followed by approval for the same request.
3. **Task end.** Fixed a false revocation report when the public key was missing. The existing task token and state stay available for retry, and the success message requires a recorded revocation.
4. **Task scope.** Aligned the preview and signer with the existing 16-prefix limit, retaining the journal prefix. Task start rejects a serialized invitation that the reader cannot accept.
5. **Call budgets.** File-backed mutations are serialized across store instances and processes. A failed increment cannot refund an earlier reservation. The file lock waits for up to two seconds. If a process is stopped in the middle of an update and leaves a lock, the mutation fails closed until the stale lock is cleared after verifying its owner is stopped.
6. **Dashboard Origin checks.** Default HTTPS and HTTP ports now match the configured port. A URL with a route, query or fragment is rejected as an Origin. Host header rules are unchanged.
7. **Dashboard streams and run lifecycle.** An expired sandbox ends its event stream. Stream output is bounded and a timed-out runner keeps its execution slot until it settles.
8. **Tracker shutdown.** The process waits for the active poll to finish before closing its history store.
9. **Gateway results and transport.** A structured result that cannot be fully inspected is denied. The non-strict core mapper retains its existing behavior. Stdio startup cleanup and local webhook lifecycle fixes are described below.
10. **Kiro handoff and release evidence.** Corrected stale setup references, put the denied step before the allowed step, and documented standalone write-invitation fallback when checking task revocation. The Kiro IDE’s live hook fields and cancellation behavior still need a human verification run.

## Six software findings addressed in the follow-up

1. **Run capacity.** The timeout response returns promptly. The sandbox and global execution slot remain reserved until the worker settles. [Regression test](../apps/dashboard-server/test/http.test.ts)
2. **Stream backpressure.** Scenario and console feeds disconnect when pending output would exceed 256 KiB. The limit applies to events, replay and heartbeats. Cleanup removes the subscription and releases capacity. [Scenario tests](../apps/dashboard-server/test/sse.test.ts) · [Console tests](../packages/gateway/test/console/routes.test.ts)
3. **Stdio startup cleanup.** Startup failure closes resources already started. A failed transport connection also removes process listeners, even if webhook cleanup fails. [Regression tests](../packages/gateway/test/serve-stdio-lifecycle.test.ts)
4. **Concurrent local webhook edits.** Create, remove and disable operations share a bounded filesystem lock across processes. [Regression test](../packages/gateway/test/webhooks/local-store.test.ts)
5. **Removed local webhooks.** Queued work and retries check the current definition before sending. Removed, disabled or unreadable definitions stop new attempts. [Integration test](../packages/gateway/test/webhooks/attach.test.ts)
6. **Webhook shutdown.** The dispatcher bounds signing lookup, request and body handling, and can stop waiting for retry delays. A successful HTTP status remains successful if body cleanup stalls. [Regression tests](../packages/gateway/test/webhooks/dispatcher.test.ts)

## Verification

- 2,036 tests passed and three tests were skipped across core, authority, gateway, dashboard server, dashboard, demo servers, test setup, scenarios, and spikes. The dedicated attack suite was excluded. Two narrowing property tests now include fixed coverage cases alongside randomized cases.
- Gateway and dashboard-server type checks passed. The TypeScript build passed in the UnInvited checkout for core, authority, gateway, demo servers, scenarios, and dashboard server. Dashboard and console asset builds passed in the review checkout.
- Two independent processes wrote to one temporary webhook store and left all 16 definitions intact.
- The rebuilt terminal verifier in the UnInvited checkout reported Access Denied without a session, then Access Approved with the matching session.

## Cycles 2–10

Completed on 2026-12-03. Each row records the scope, outcome and verification for one pass.

| Cycle | Scope | Outcome | Verification |
| --- | --- | --- | --- |
| 2 | Setup and signing keys | Concurrent first-time key initialization now publishes complete files and reuses the winning private key. Key directories need same-directory hard links. | Keystore and setup tests, two independent key initializers, signed-session demo |
| 3 | Revocation persistence | The file store preserves existing revocations across Windows and Unix line endings. | File-store regression and gateway revocation tests |
| 4 | Kiro hook input | The three command hooks now share a bounded stdin reader that detaches listeners and pauses the stream on timeout. The reader accepts up to 4 MiB. | UTF-8, timeout and size regressions, launcher tests |
| 5 | Local approval storage | Queue capacity and mutations are serialized across processes, including startup cleanup. Creation and updates enforce the same byte limit as reads. | File-store and local approval integration tests, two independent approval writers |
| 6 | Hosted webhook lifecycle | Delivery attempts check the current definition. Automatic disable only updates an active row, so it preserves the first disable time and cannot bring back a removed row. | Memory and SQLite contracts, webhook integration tests |
| 7 | Console live stream | Disconnect cancels the response reader and retry delay. The shared parser bounds complete and partial lines in bytes and advances its replay cursor only on valid timestamps. | Live relay, disconnect and byte-limit tests |
| 8 | Dashboard sandbox lifecycle | Close stops new sandbox creation and waits for a directory already being created before removing it. | Registry lifecycle and property tests, dashboard HTTP tests |
| 9 | Tracker polling | The tracker disposes of transports that arrive after the deadline. Polls against independent stores can proceed concurrently. | Scheduler deadline and concurrency tests, tracker integration tests |
| 10 | Release and regression checks | Generated Vitest reports are excluded from Git and Docker build inputs. Rebuilt the local artifacts and reran the test suites and terminal demo. | Type checks, build and deployment-file tests, terminal walkthrough |

### Verification for cycles 2–10

- 2,052 tests passed across nine packages, with three configured skips. The dedicated attack suite was excluded. Type checks passed in all nine packages.
- Core, authority, gateway, demo servers, scenarios and dashboard server passed their TypeScript builds. Dashboard and console assets built and passed the built-asset tests.
- Two independent processes agreed on one signing key pair. Two other processes submitted to one approval queue and preserved its one-record quota.
- The terminal verifier printed Access Denied without a session and Access Approved with the matching signed session.

## Manual Kiro acceptance

Verify the Power import, MCP name and environment substitution, terminal and IDE access decisions, actual hook field names, checkbox timing, and the task lifecycle on completion, cancellation and failure. Record the Kiro version and outcomes in the [Kiro checklist](kiro-demo.md#checklist). Record field names only and use file existence to confirm token removal.

Kiro 1.5.49 imported the local Power on 2026-12-03 as `power-power-uninvited`. Its first connection closed. A local stdio smoke run passed with the same signed invitation before and after setting the session. Both task launchers passed a synthetic cancellation and failure lifecycle. Kiro IDE event delivery remains pending. [Observed results and manual steps](kiro-demo.md#kiro-ide-acceptance-on-windows)
