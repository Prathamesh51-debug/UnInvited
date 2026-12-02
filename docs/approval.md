# Human approval

A third gate lets a person say yes to individual calls. It runs only after the identity check and the authority check both allow a call, so it can only subtract: it never allows a call those checks denied, and a released call is checked again before it is forwarded.

Add an `approvals` section to `uninvited.config.json`. Every field is optional.
```json
{
  "approvals": {
    "rules": [
      { "tool": "mail/send_export" },
      { "tool": "crypt/*", "resourcePrefix": "/hr/", "preview": true }
    ],
    "holdMs": 15000,
    "graceMs": 60000,
    "maxPending": 20
  },
  "approvalDir": ".uninvited/approvals"
}
```
- `tool` is `alias/tool` or `alias/*`. `resourcePrefix` is an absolute, normalized path ending in `/`, matched on whole path segments; a call whose resource cannot be read matches a prefix rule. At most 50 rules. Unknown keys, NUL characters, and out-of-range numbers are rejected.
- `holdMs` is how long the gateway holds a matching call waiting for a decision (default 15000, 1000 to 120000). `graceMs` is how long a timed-out request stays decidable (default 60000, 5000 to 300000). `maxPending` caps held and timed-out requests together (default 20, 1 to 100).
- `preview: true` shows a redacted preview of the arguments to the approver. It is off by default.
- Rules are re-read on each matching call, and a rules file that cannot be read denies the call.

How to approve:
1. Run `uninvited ui` and open the **Approvals** tab. It lists each waiting request with its server alias, tool, resource, argument names, and state, and refreshes every 2 seconds. The same tab edits the rules, the preview flag, and the three limits.
2. Choose **Allow once** or **Deny**. Allow once releases that one call. In hosted mode the same routes sit under `/api/ws/approvals` and need your workspace key as the bearer.

What the agent sees:
- Allow once: the call is forwarded and returns the tool's result. The gateway checks both gates again and compares the tool fingerprint first; a changed tool is denied with `approval_stale`.
- No decision within `holdMs`: the call is denied with `approval_timeout`. The text names the request id and says to allow it and retry. An allow within `graceMs` creates a single-use grant. The next call with the same alias, tool, fingerprint, resource, and arguments consumes it. Any other call makes a new request.
- Other denials: `approval_denied` (the approver said no), `approval_queue_full` (`maxPending` reached), `approval_aborted` (the connection dropped during the hold), `approval_unavailable` (gateway closed or restarted, or the store or rules could not be read). The text carries the alias, tool, and request id only.

Limits:
- Whether Kiro or another client stops waiting on a tool call before `holdMs` is unverified. The hold-then-retry pattern exists for that reason. A short `holdMs` is safe; a client that gives up early needs one retry.
- Local mode builds the gate only if the `approvals` key exists when `serve` starts. Adding the section to a running gateway needs a `serve` restart. Edits to rules already in the section apply without a restart.
- Holds are lost on restart. The local file store drops requests of a dead process at startup, and the hosted store is in memory per workspace, so a restart, rebuild, or expiry denies every hold.
- The preview shows at most a 4-character prefix of a string argument plus its length, and only a length for values that look like secrets or are longer than 64 characters. It still reaches the authenticated approver, so leave it off for sensitive tools. Events, audit lines, and agent-facing text never carry argument values.
- It is one approver decision per call, with no roles, no notification channel, and no multi-instance hosted deployment.
