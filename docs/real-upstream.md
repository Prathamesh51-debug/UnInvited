# Real upstream: a filesystem MCP server behind UnInvited

This page shows how to put UnInvited in front of a filesystem-shaped MCP server instead of the project's own `crypt` and `mail` demos. There are two routes:

1. The official `@modelcontextprotocol/server-filesystem`, started with `npx`. It needs network access on first run and is never run in CI.
2. An in-repo fixture, `filesystem-like`, with the same tool names and similar descriptions and input schemas. It is offline and is what the tests exercise.

Run every command from the repo root in PowerShell. Build first: `pnpm -r build`.

## Run the support-ticket demo

In the Kiro terminal at the repository root, run the built gateway and filesystem fixture with:

```powershell
node scripts/verify-filesystem.mjs
```

The script starts a separate filesystem MCP process with a temporary support folder and a temporary payroll folder. It uses one signed read invitation scoped to the support folder. The gateway returns the support ticket and denies the payroll read with an audit event. Setup and cleanup are automatic, and the script keeps the invitation out of the output.

The script uses an MCP client and the bundled filesystem server. Kiro’s integrated terminal can display the demo, and the Power connection has its own acceptance steps.

## 1. The official server (needs network)

Status: **not run for this page.** The package name and arguments below come from the task brief, not from a run. Check them against the package's own README before use: the exact package name, its version, whether it takes the allowed directory as a plain argument, and which tool names and argument names it exposes.

The gateway's identity rules for `npx` servers (`packages/core/src/server-identity.ts`):

- `command` must be `npx` or `npx.cmd`. With `npx`, `identityDir` is not required (`packages/gateway/src/config.ts`).
- The first argument that does not start with `-` is the package. It must end in an exact version, `@x.y.z`. A missing version, `latest`, a range, or a partial version such as `1.2` is rejected with `npx_version_missing`, `npx_version_latest`, or `npx_version_range`.
- `-p`, `--package`, `-c`, and `--call` are rejected (`npx_unsupported_flag`).
- The server identity is a hash of the package name, the version, and all `args`. Changing any argument, including the allowed directory, changes the identity and needs a new `approve`.

Config entry (replace `<x.y.z>` with the exact version you checked, and the directory with yours):

```json
{
  "alias": "fs",
  "transport": "stdio",
  "command": "npx",
  "args": ["-y", "@modelcontextprotocol/server-filesystem@<x.y.z>", "C:/path/to/allowed-dir"]
}
```

The unversioned form `npx -y @modelcontextprotocol/server-filesystem <dir>` is what the server's own docs show, but UnInvited refuses to compute an identity for it.

The `resources` entry (section 3) must name the real tool names and path argument of that server. List them first with `approve` and read its output.

## 2. The in-repo fixture (offline)

`packages/demo-servers/src/filesystem-like.ts` registers `read_file`, `list_directory`, `write_file`, and `search_files`, each taking a `path` (and `content` or `pattern`). Every path is confined to one root directory, with symlinks resolved. It makes no network call. It was written for this repository and is not a copy of the official server.

Start it by hand (it speaks JSON-RPC on stdout and waits for a client):

```powershell
node packages/demo-servers/bin/filesystem-like-stdio.mjs <allowed-directory>
```

Add this to a gateway config, for example a copy of `uninvited.config.json` (paths are relative to the config file's folder):

```json
{
  "version": 1,
  "lockfile": "uninvited.lock",
  "auditLog": ".uninvited/audit.jsonl",
  "resources": {
    "fs": {
      "read_file": { "arg": "path" },
      "list_directory": { "arg": "path" },
      "write_file": { "arg": "path" },
      "search_files": { "arg": "path" }
    }
  },
  "servers": [
    {
      "alias": "fs",
      "transport": "stdio",
      "command": "node",
      "args": ["packages/demo-servers/bin/filesystem-like-stdio.mjs", "<allowed-directory>"],
      "cwd": ".",
      "identityDir": "packages/demo-servers/dist"
    }
  ]
}
```

For a local command, `identityDir` is required: the gateway hashes the files in that folder, plus `command` and `args`, as the server identity.

## 3. Resource mapping

`resources.<alias>.<tool>.arg` names the tool argument that holds the path the invitation is checked against. For the fixture and, as far as the brief states, the official server, that argument is `path`. A tool with no `resources` entry has no resource to check, so check this table against the tools you actually approve.

The gateway normalizes the value before any policy check (security invariant 2). It must be absolute and `/`-rooted, and it rejects `..` and encoded separators. A Windows absolute path such as `C:\...` fails normalization.

Checked on 2026-12 with the command in section 5:

| Resource | Result |
|---|---|
| `/docs/a.md` (invitation prefix `/docs/`) | `ALLOW` |
| `/private/x.txt` | `DENY logic` |
| `/docs/../private/x.txt` | `DENY resource_invalid` |
| `C:\Users\...\root\docs\a.md` (Windows absolute) | `DENY resource_invalid` |
| `/docs/new.txt` with `fs__write_file` (not in the invitation) | `DENY logic` |

The gateway forwards the argument unchanged. The fixture treats a path starting with `/` as relative to its configured root on every platform (a virtual root), unless that path already lies inside the root as an OS path. So `/docs/a.md` reads `<root>/docs/a.md` on Windows, Linux, and macOS. OS absolute paths inside the root (such as `C:\...\root\docs\a.md`) still work, and `..`, NUL, and symlink escapes are still rejected.

Checked on Windows with the built `dist`, a temp config and a temp key directory, using `approve`, `invite --tools fs__read_file --prefix /docs/`, and then both `check` and a real `serve` session over stdio:

| Resource | `check` | Real gateway call |
|---|---|---|
| `/docs/a.md` | `ALLOW blocks=0` | returned `hello` |
| `/private/x.txt` | `DENY logic blocks=0` | error `authority_denied` |
| `/docs/../private/x.txt` | `DENY resource_invalid blocks=0` | error `resource_invalid` |

The test `packages/demo-servers/test/filesystem-like-stdio.test.ts` runs the same flow in memory with no path-mapping shim.

**Open limitation, official server on Windows.** The official server takes absolute OS paths. On Windows those look like `C:\...`, which fails normalization and does not fit a `/`-rooted resource prefix, so its paths cannot be invited by prefix there. This is not solved. The official server was not run for this page. On Linux or macOS its paths are `/`-rooted, so a prefix such as `/srv/files/docs/` would apply (not run).

## 4. Approve

```powershell
node packages/gateway/bin/uninvited.mjs approve fs --config <your-config>.json
```

Checked output for the fixture: `approved fs: identity sha256:... and 4 tools`, then one `sha256:...` fingerprint per tool, exit 0. This writes `uninvited.lock` next to the config. Read `diff fs` before approving any later change.

## 5. Invite and check

```powershell
$token = node packages/gateway/bin/uninvited.mjs invite --tools fs__read_file --prefix /docs/ --expires 1h
node packages/gateway/bin/uninvited.mjs check $token fs__read_file /docs/a.md
node packages/gateway/bin/uninvited.mjs check $token fs__read_file /private/x.txt
node packages/gateway/bin/uninvited.mjs check $token fs__read_file /docs/../private/x.txt
node packages/gateway/bin/uninvited.mjs check $token fs__write_file /docs/new.txt
```

`invite` and `check` use the root key in `~/.uninvited` by default; add `--key-dir <path>` to use another folder. Both print a `biscuit-wasm loading` line and a Node `ExperimentalWarning` on stderr. Expected stdout, in order: `ALLOW blocks=0`, `DENY logic blocks=0`, `DENY resource_invalid blocks=0`, `DENY logic blocks=0`.

`check` tests the invitation only. It does not start the server or compare fingerprints.

## 6. Kiro `mcp.json` entry

`init` prints this entry; paste it into `.kiro/settings/mcp.json` yourself (agents cannot write that folder). Use your config path and your invitation:

```json
{
  "mcpServers": {
    "uninvited": {
      "command": "node",
      "args": ["D:/Kiroween/packages/gateway/bin/uninvited.mjs", "serve", "--config", "D:/Kiroween/<your-config>.json"],
      "env": { "UNINVITED_TOKEN": "<paste output of: uninvited invite ...>" }
    }
  }
}
```

The agent sees the tool as `fs__read_file`.

## 7. Expected results through the gateway

From `filesystem-like-stdio.test.ts` (in-memory, temp directories; invitation for `fs__read_file` under `/docs/`):

| Call | Result |
|---|---|
| `fs__read_file` `/docs/a.md` | Allowed, returns the file text. The fixture receives one call. |
| `fs__read_file` `/private/x.txt`, `/docs/../private/x.txt`, `/docs/%2e%2e/private/x.txt`, `/docs/..%2Fprivate/x.txt`, `/docs\..\private\x.txt` | Denied. The fixture receives no call and the secret text is not returned. |
| `fs__write_file` or `fs__list_directory` | Denied: not in the invitation. No call reaches the fixture. |
| `fs__read_file` after the server's `read_file` description is changed | Denied with reason `tool_changed` ("Not who you invited"). The fixture receives no call. |

Run it with `pnpm --filter @uninvited/demo-servers exec vitest run test/filesystem-like-stdio.test.ts`.

## Not covered

- The official server was not run for this page. Its tool names, argument names, version, and behavior are unchecked.
- An allowed `read_file` can still return data the agent passes on. UnInvited checks the call, not what the agent does with the result.
