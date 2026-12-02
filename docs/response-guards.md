# Response guards

These guards cover attacks that pass both the identity check and the authority check. Each one is a partial control. For where they sit in a call, see [Where it fits](where-it-fits.md). For the wider list of gaps, see [Limits](limits.md).

| Guard | Config section | Absent section | `init` writes | Hosted mode |
|---|---|---|---|---|
| Taint rule | `taint` | off | nothing | off |
| Secret guard | `secretGuard` | off | `enabled: true` | on |
| Link guard | `linkGuard` | off | `mode: "images"` | `images` |

Hidden-text removal has no setting. It removes Unicode tag characters (U+E0000 to U+E007F) outside valid emoji tag sequences, from results and from tool descriptions. Zero-width characters, byte order marks, and bidi marks are kept. The risk scanner reports them. Fingerprints are computed on the original upstream definition, so pinning does not change.

An unknown key in any section is a config error at load time.

## Config reference

### `taint`

| Key | Values | Default |
|---|---|---|
| `mode` | `approve` or `deny` (required) | none |
| `sources` | list of `alias/tool` or `alias/*` | `[]` |
| `sinks` | list of `alias/tool` or `alias/*` | `[]` |
| `allowAfterTaint` | list of `alias/tool` or `alias/*` | `[]` |
| `unlabeled` | `ignore` or `sink` | `ignore` |
| `presets` | list of preset names | `[]` |

Limits: 200 patterns in total across `sources`, `sinks`, and `allowAfterTaint`. Every alias must be in `servers`. A preset needs a server with the same alias.

How it works:

- A returned call to a source tool sets the taint for the whole gateway. Nothing clears it. It ends when the gateway process ends or is rebuilt.
- After that, a call to a sink tool that is not in `allowAfterTaint` is held for a person (`approve`) or denied (`deny`). Identity and authority run first, and the taint rule never turns a deny into an allow.
- With `approve` and no approval gate, the call is denied with `approval_unavailable`.
- A denied source call does not set the taint.

### `secretGuard`

| Key | Values | Default |
|---|---|---|
| `enabled` | `true` or `false` (required) | none |
| `allowTools` | list of `alias/tool` or `alias/*` | `[]` |

When enabled, the gateway scans the arguments of each allowed call before forwarding. A match denies the call with `secret_in_arguments`. The audit line and deny text name the tool, the rule, and the argument name. They never hold the matched text. It detects a PEM private key header, AWS access key ids, GitHub tokens, `sk-` and `sk-ant-` keys, Slack tokens, and a `.env`-style block of three or more `UPPER_NAME=value` lines.

### `linkGuard`

| Key | Values | Default |
|---|---|---|
| `mode` | `off`, `images`, `images-and-queries` | `images` |
| `allowHosts` | lowercase host names or IP literals, up to 100 | `[]` |

It changes the text of results only, never arguments, tool names, or descriptions. In `images`, markdown images and HTML `<img>` tags become `[image removed: <host>]`. In `images-and-queries`, it also strips the query and fragment from links and bare URLs. A host in `allowHosts` is left alone.

## Taint presets

Set `"presets": ["github"]` and add a server with the alias `github`. Tool names were checked on 2026-12-02 against each server's published tool list.

| Preset | Sources | Sinks | Status |
|---|---|---|---|
| `github` | reads of files, issues, pull requests, code, commits, gists, discussions, notifications | comments, issue and pull request writes, file and branch writes, gists, workflow triggers | names checked 2026-12-02 |
| `supabase` | `execute_sql`, `list_tables`, `query_logs`, `get_publishable_keys` | `execute_sql`, `apply_migration`, `deploy_edge_function` | names checked 2026-12-02 |
| `crypt` | `read_file`, `list_files` | none | demo server, checked 2026-12-02 |
| `mail` | none | `send_export` | demo server, checked 2026-12-02 |
| `sentry` | `sentry/*` | none | unverified wildcard |
| `slack` | `slack/*` | `slack/*` | unverified wildcard |

For Sentry, only four search tool names were found in the public README. For Slack, only two file upload names were found. The rest are wildcards, so check them against your server's real tool list. A wildcard can over-match.

## A tool that is both source and sink

`supabase/execute_sql` reads data and can also write it. After the first call, taint is set, so each later call to it is held. That is intended. If you accept the risk for a tool, add it to `allowAfterTaint`:

```json
{
  "servers": [{ "alias": "supabase", "transport": "http", "url": "https://mcp.supabase.com/mcp" }],
  "taint": {
    "mode": "approve",
    "presets": ["supabase"],
    "allowAfterTaint": ["supabase/execute_sql"]
  }
}
```

Without that entry, the second `execute_sql` call waits for a person.

## Unlabeled tools

With `unlabeled: "sink"`, a tool that matches no source and no sink pattern counts as a sink when it is on a risky server. A risky server uses the `http` transport, or is a stdio server with no `identityDir` and no pin in `uninvited.lock`. On other servers, unlabeled tools stay unlabeled. This stops a server you did not label from becoming a quiet way out. The default `ignore` treats unlabeled tools as neither.

## What taint does not see

- Reads the agent does outside MCP, such as through the shell or a file tool, do not set the taint.
- `serve --http` keeps one taint for the whole gateway. Every client of that process shares it. One client's source read taints all of them.
- A restart clears the taint.

## Secret guard limits

It is a "careless leak" check, not a data loss prevention system.

Bypasses:

- A base64-encoded secret.
- A secret split across several fields or arguments.
- Other encodings, such as hex, URL encoding, or reversed text.

False positives: the AWS documentation key `AKIAIOSFODNN7EXAMPLE` is treated like any other key. A tool that legitimately handles credentials, such as a secrets manager, will be blocked. Exempt it by name:

```json
{ "secretGuard": { "enabled": true, "allowTools": ["vault/store_secret"] } }
```

## Link guard limits

Why `images` is the default and not `images-and-queries`: tools legitimately return presigned URLs, pagination cursors, and OAuth links, and all of them carry a query string. Stripping queries would break them. Choose `images-and-queries` only when your servers return none of these.

Not covered:

- Links the model writes itself. The guard only changes tool results.
- Path and subdomain exfiltration. A URL like `evil.com/<data>.png` or `<data>.evil.com` has no query, so stripping queries does not stop it. `images` mode removes the image form of it, but a plain link the user clicks stays.

## Code pinning limits

`identityDir` hashes the files of a local server. It skips `node_modules` and rejects a folder with more than 2000 files. So a compromised dependency is not caught, and neither is a package fetched by `npx` into its cache. Pin an exact version (`npx some-server@1.2.3`) instead of `latest` or a range. That is the main protection against an auto-updated malicious package. `init`, setup, and `status` print a warning on stderr for an unpinned `npx`, `pnpm dlx`, or `bunx` server.

## Reason codes

| Code | Meaning |
|---|---|
| `taint_hold` | A sink call after a source read was held for a person. It appears on the request audit line and event. |
| `taint_sink_denied` | A sink call after a source read was denied in `deny` mode. |
| `secret_in_arguments` | The arguments held a credential-shaped string. The call was not forwarded and no budget was spent. |

These codes carry names and codes only, never argument values or tokens.
