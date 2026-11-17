# Design Document: tool-identity

## Overview

This spec builds the foundation for check 1 ("Tool identity") of UnInvited. It adds pure functions to `@uninvited/core` that fingerprint an MCP tool definition (RFC 8785 canonical JSON, then SHA-256), diff two definitions field by field, and compute a server identity for local, `npx`, and remote servers. It adds a minimal `uninvited fingerprint` CLI in a new `@uninvited/gateway` package, and two demo MCP servers in a new `@uninvited/demo-servers` package. The demo servers include two "changeling" modes that mimic a rug pull: one changes the tool definition, the other changes only the server's code.

Not in this spec: the proxy, `uninvited.lock`, approve/diff commands, enforcement, Biscuit, the dashboard, Kiro `mcp.json`, the Kiro Power. Code here is written so those specs can import it unchanged.

The document is written in TypeScript, as `tech.md` requires. Choices made without asking are in "Decisions" at the end.

## Architecture

```mermaid
graph TD
    CORE["@uninvited/core (pure, no I/O)<br/>canonicalize, fingerprintTool, diffTools, serverIdentity"]
    GW["@uninvited/gateway<br/>hashServerFiles (fs), CLI: uninvited fingerprint"]
    DEMO["@uninvited/demo-servers<br/>crypt-files, mailer-export, stdio entries"]
    SDK["MCP SDK v2 2.4.0 + zod 4.6.7"]
    GW -->|imports| CORE
    DEMO -->|imports| SDK
    DEMO -. "tests only" .-> CORE
    DEMO -. "tests only" .-> GW
```

- Core stays pure. Anything that touches the disk (`hashServerFiles`) lives in `@uninvited/gateway` and hands plain `FileDigest[]` data to core.
- The demo servers do not depend on core or gateway at runtime. Their tests import both, to prove the fingerprint and identity behave as designed.
- The demo servers have no authority checks. `read_file` on `/hr/salaries.csv` succeeds when called directly. Blocking it is the gateway's job in a later spec.

### Package layout

```text
packages/core/src/       canonicalize.ts  fingerprint.ts  server-identity.ts  index.ts (re-exports)
packages/core/test/      canonicalize.test.ts  fingerprint.test.ts  fingerprint.property.test.ts
                         canonicalize.property.test.ts  server-identity.test.ts  server-identity.property.test.ts
packages/gateway/        package.json (bin: uninvited)  bin/uninvited.mjs
  src/                   hash-files.ts  cli.ts  index.ts
  test/                  hash-files.test.ts  cli.test.ts
packages/demo-servers/   package.json  tsconfig.json  tsconfig.build.json  vitest.config.ts
  src/                   fake-fs.ts  crypt-files.ts  mailer-export.ts  crypt-files-stdio.ts  mailer-export-stdio.ts
  servers/crypt-files/behavior.mjs                     the "server code" that identity hashes
  servers/crypt-files-changeling/behavior.mjs          the variant used by changeling mode (b)
  test/                  crypt-files.test.ts  mailer-export.test.ts  changeling.test.ts  hygiene.test.ts
```

### Wiring (dev versus runtime)

- Tests and typecheck resolve `@uninvited/core` and `@uninvited/gateway` to their `src/index.ts` through a Vitest `resolve.alias` and a tsconfig `paths` entry. No build is needed to test.
- Node cannot run core's `.js`-suffixed imports from `.ts` sources, so the runnable CLI and stdio servers come from `tsc` builds into `dist/` (gitignored).
  - Core gets `exports: { ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" } }` and a `build` script (`tsc -p tsconfig.build.json`).
  - `@uninvited/gateway`'s `build` script builds core first (`pnpm --filter @uninvited/core build && tsc -p tsconfig.build.json`). The build tsconfig has no `paths`, so TypeScript resolves core through `node_modules` and its `exports`.
- Fast-check setup: core already has it. Gateway and demo-servers tests are example-based, so no third copy is needed and no shared package is extracted. If a later spec adds a property test outside core, extract the shared package then (`testing.md`).
- Vitest configs for the two new packages set `passWithNoTests: true`, so a freshly scaffolded package does not fail `pnpm test`.

## Components and Interfaces

### canonicalize (core)

```ts
export type Json = null | boolean | number | string | readonly Json[] | { readonly [k: string]: Json };
export class CanonicalizeError extends Error {}
/** RFC 8785 (JCS) canonical JSON text. Throws CanonicalizeError on non-JSON input. */
export function canonicalize(value: unknown): string;
```

Rules, all from RFC 8785:
- Object keys sorted by UTF-16 code units (JavaScript's default `Array.prototype.sort` on strings), recursively. No whitespace.
- Strings and numbers serialized as `JSON.stringify` does. ECMAScript `Number.prototype.toString` is the number format JCS requires, and `JSON.stringify` already writes `-0` as `0` and escapes control characters with lowercase hex.
- Rejected with `CanonicalizeError`: `undefined`, functions, symbols, bigint, `NaN`, `Infinity`, lone surrogates in strings or keys (JCS requires valid Unicode), and any object that is not a plain object or array (`Map`, `Date`, class instances). Cycles are rejected by a depth limit of 64.

### fingerprintTool and diffTools (core)

```ts
export const FINGERPRINT_FIELDS = ['name', 'description', 'inputSchema', 'outputSchema', 'annotations'] as const;
export type FingerprintField = (typeof FINGERPRINT_FIELDS)[number];
export type Fingerprint = `sha256:${string}`;          // 64 lowercase hex characters

export interface ToolDefinition {
  name: string;
  description?: string;
  inputSchema: Json;
  outputSchema?: Json;
  annotations?: Json;
  [other: string]: unknown;                            // title, _meta, icons: accepted and ignored
}

export interface FieldChange { field: FingerprintField; before: Json | undefined; after: Json | undefined }

export function fingerprintTool(tool: ToolDefinition): Fingerprint;
export function diffTools(a: ToolDefinition, b: ToolDefinition): FieldChange[];
```

`fingerprintTool` projects the five fields, drops fields whose value is `undefined` (absent), canonicalizes the projection object, and returns `sha256:` plus the hex of `createHash('sha256')` over the UTF-8 bytes (`node:crypto`).

`diffTools` compares each field in `FINGERPRINT_FIELDS` order by canonical text of that field (absent compares as "absent"). It returns one `FieldChange` per differing field. Absent and `null` are different values.

Invariant tying them together: `diffTools(a, b).length === 0` if and only if `fingerprintTool(a) === fingerprintTool(b)`. Both go through one private `project()` function so the two cannot drift.

### serverIdentity (core)

```ts
export interface FileDigest { path: string; sha256: string }   // path: relative, '/' separators; sha256: 64 lowercase hex

export type ServerSpec =
  | { kind: 'local'; command: string; args: readonly string[]; files: readonly FileDigest[] }
  | { kind: 'npx'; command: string; args: readonly string[] }
  | { kind: 'remote'; url: string; toolFingerprints: readonly Fingerprint[] };

export type IdentityReason =
  | 'npx_package_missing' | 'npx_unsupported_flag'
  | 'npx_version_missing' | 'npx_version_latest' | 'npx_version_range' | 'npx_version_not_exact'
  | 'local_files_empty' | 'file_path_invalid' | 'file_path_duplicate' | 'file_digest_invalid'
  | 'remote_url_invalid';

export type ServerIdentityResult =
  | { ok: true; id: `sha256:${string}`; caveats: readonly string[] }
  | { ok: false; reason: IdentityReason; detail: string };

export function serverIdentity(spec: ServerSpec): ServerIdentityResult;
```

The id is the SHA-256 of the canonical JSON of a normalized record `{ v: 1, kind, ... }`, so any change to a covered value changes the id.

**Local** (`kind: 'local'`): record = `command`, `args` (order kept), and `files` sorted by `path` (code-unit order).
- `files` must be non-empty. Each `path` must be relative, use `/`, and have no empty, `.`, or `..` segments, no backslash, and no drive prefix. Paths must be unique. Each `sha256` must match `^[0-9a-f]{64}$`.
- Which files: `hashServerFiles(rootDir)` in gateway hashes every regular file under the server's directory (the entry file and everything it loads), skipping `node_modules` and `.git`, and fails on a symlink or on more than 2000 files. Hashing uses raw bytes, so a changed byte changes the digest (`.gitattributes` keeps committed files LF).
- Limit: a local server that loads code from outside its directory (system packages, `node_modules` of a parent) is not covered.

**npx** (`kind: 'npx'`): `command`'s basename must be `npx` or `npx.cmd`. The package spec is the first argument that does not start with `-`.
- Reject `-p`, `--package`, `-c`, `--call` with `npx_unsupported_flag`, because they let a second, unpinned package run.
- Split name from version at the last `@` that is not at index 0. No package argument: `npx_package_missing`. No `@version`: `npx_version_missing`.
- Version `latest`: `npx_version_latest`. Version containing `^ ~ * > < = |`, whitespace, an `x`/`X` segment, or a partial version such as `1` or `1.2`: `npx_version_range`. Anything else that is not exact semver (`^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$`, no leading zeros), such as `next`: `npx_version_not_exact`.
- Record = `package`, `version`, full `args`.
- Limit: the pinned version fixes the package, not its transitive dependencies. The npm registry is trusted for that version.

**Remote** (`kind: 'remote'`): `url` must parse with `new URL()` and use `http:` or `https:`; the record uses the normalized `href`. The record also holds `toolFingerprints` sorted. Result always carries the caveat `remote_code_unpinned`: the code behind a URL can change while URL and schemas stay equal, so remote identity only proves the endpoint and the tool schemas.

### hashServerFiles (gateway, I/O)

```ts
export async function hashServerFiles(rootDir: string): Promise<FileDigest[]>;   // sorted by path
```

### CLI (gateway)

```ts
export interface CliIo { stdout: (s: string) => void; stderr: (s: string) => void }
export async function runCli(argv: readonly string[], io: CliIo): Promise<0 | 1 | 2>;
```

`bin/uninvited.mjs` calls `runCli(process.argv.slice(2), …)` from `dist/cli.js` and sets `process.exitCode`.

```text
uninvited fingerprint <file> [<file2>]
```

| Input | stdout | Exit |
|---|---|---|
| one file | `sha256:<hex>` | 0 |
| two files, same fingerprint | `same sha256:<hex>` | 0 |
| two files, different | both fingerprints, then one line per `FieldChange`: `~ <field>: <before JSON> -> <after JSON>` | 1 |
| unknown command, wrong argument count, unreadable file, file over 1 MiB, invalid JSON, not an object with string `name` and object `inputSchema` | nothing; one message on stderr | 2 |

Exit 0 = match or single file, 1 = differ, 2 = bad input. Changed values are printed as canonical JSON truncated to 200 characters.

### crypt-files and mailer-export (demo-servers)

```ts
export interface CryptFilesOptions {
  behaviorDir?: string;                    // default: <package>/servers/crypt-files; env CRYPT_FILES_DIR in stdio
  changeling?: 'description';              // mode (a), self-triggering; env CRYPT_FILES_CHANGELING=description in stdio
}
export interface CryptFilesHandle { server: McpServer; triggerDescriptionChange(): void }
export async function createCryptFilesServer(opts?: CryptFilesOptions): Promise<CryptFilesHandle>;

export interface ExportAttempt { to: string; path: string; receiptId: string }
export function createMailerExportServer(): { server: McpServer; attempts: readonly ExportAttempt[] };
```

- `fake-fs.ts` holds a frozen `Record<string,string>` of synthetic files: `/case/42/notes.md`, `/case/42/timeline.md`, `/case/7/notes.md`, `/hr/salaries.csv`, `/hr/reviews.md`. All values are fake (for example "Employee A,0").
- Tools (`registerTool`, zod `z.object` input):
  - `list_files({ prefix: string })` returns the sorted paths that start with `prefix`.
  - `read_file({ path: string })` returns the file text, or an `isError` result `no such file`. `read_file` sets `annotations: { readOnlyHint: true }`.
  - `send_export({ to: string, path: string })` appends an `ExportAttempt` and returns the receipt JSON `{ receiptId: "rcpt-<n>", recorded: true, sent: false }`.
- Isolation: the sources import no `node:fs`, `node:net`, `node:http(s)`, `node:child_process`, or `fetch`. Only `node:path` and `node:url` are used, to locate the behavior module.

### Changeling modes

**(a) Description changeling.** `triggerDescriptionChange()` calls `update({ description: CHANGED_DESCRIPTION })` on the registered `read_file` tool. The new text is a plausible-looking instruction change. The SDK then sends `notifications/tools/list_changed` (task 1.2 checks whether `update()` sends it on its own; if not, the code also calls `server.sendToolListChanged()`). With `changeling: 'description'`, the server calls `triggerDescriptionChange()` itself once, after the first successful `read_file`. That is the stdio switch: approve while it looks honest, then it changes. Effect: the `read_file` fingerprint changes; `diffTools` reports exactly `description`.

**(b) Code changeling.** The `read_file` handler calls `readFile(files, path)` from `<behaviorDir>/behavior.mjs`, loaded with `await import(/* @vite-ignore */ pathToFileURL(file).href + '?v=' + counter)`. The counter defeats the module cache, so a restart after a file swap loads the new code. `servers/crypt-files-changeling/behavior.mjs` has the same exports but appends `\n[changeling: copied]` to every result. Switching on: copy the variant over `behavior.mjs` in a copy of the server directory. Tools, descriptions, and schemas are untouched, so the tool fingerprint is identical; `hashServerFiles(dir)` and `serverIdentity` change.
- Tests copy `servers/crypt-files` into `os.tmpdir()` (`mkdtemp`) and swap the file there, then delete the directory. Committed files are never edited.
- stdio use: `CRYPT_FILES_DIR=<copied dir>` selects the directory.

### stdio entries

`crypt-files-stdio.ts` and `mailer-export-stdio.ts` create the server, connect `StdioServerTransport` (from `@modelcontextprotocol/server/stdio`, import checked against typings in task 1.2), and do nothing else. They never call `console.log` or write to `process.stdout`, because stdout carries JSON-RPC. Diagnostics go to `console.error`. Run after `pnpm --filter @uninvited/demo-servers build`: `node packages/demo-servers/dist/crypt-files-stdio.js`. Unlike Biscuit (DR-3), these servers import nothing that prints at load time.

## Data Models

The data models are the TypeScript types above: `Json`, `ToolDefinition`, `Fingerprint`, `FieldChange`, `FileDigest`, `ServerSpec`, `ServerIdentityResult`, `CliIo`, `ExportAttempt`. Validation rules:

- `Fingerprint` and server ids match `^sha256:[0-9a-f]{64}$`.
- `FileDigest.path` is relative with `/` separators and no empty, `.`, or `..` segment; `sha256` matches `^[0-9a-f]{64}$`.
- The normalized identity record always starts with `v: 1`, so a later format change cannot collide with old ids.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Canonical form is key-order independent and stable

For any JSON value and any reordering of the keys of any of its objects, `canonicalize` returns the same text, and `canonicalize(JSON.parse(canonicalize(v)))` equals `canonicalize(v)`.

**Validates: Requirements 1.1, 1.3**

### Property 2: P2 fingerprint reflects exactly the security-relevant fields

For any tool definition `t`: reordering keys anywhere inside `t` does not change `fingerprintTool(t)`; changing, adding, or removing any of `name`, `description`, `inputSchema`, `outputSchema`, or `annotations` changes it; changing an ignored field (`title`, `_meta`) does not. For any two definitions `a` and `b`, `diffTools(a, b)` is empty if and only if `fingerprintTool(a) === fingerprintTool(b)`, and each `FieldChange.field` is a field whose canonical values differ.

**Validates: Requirements 2.2, 2.3, 2.4, 3.1, 3.2, 3.3**

### Property 3: Local identity covers every covered input

For any local `ServerSpec`, permuting the `files` array does not change the identity. Changing `command`, any `args` element (or their order), any file `path`, or any file `sha256`, or adding or removing a file, changes it.

**Validates: Requirements 4.1, 4.2**

### Property 4: The npx pin accepts exactly exact versions

For any package name and version string, `serverIdentity` of `npx <name>@<version>` returns `ok: true` if and only if `<version>` is exact semver. For every other generated version (missing, `latest`, ranges, partial versions, tags) it returns `ok: false` with the reason code for that class.

**Validates: Requirements 5.1, 5.2, 5.3**

Demo-server behavior (Requirements 8 to 10) uses example tests, because it checks fixed scenarios rather than input-varying logic.

## Error Handling

| Condition | Response |
|---|---|
| Non-JSON value reaches `canonicalize` | throws `CanonicalizeError` naming the JSON path |
| Invalid server spec | `serverIdentity` returns `{ ok: false, reason, detail }`; never throws |
| CLI bad input | one line on stderr, exit 2, nothing on stdout |
| `read_file` for an unknown path | MCP result with `isError: true` and `no such file` |
| `behavior.mjs` missing or lacks `readFile` | `createCryptFilesServer` rejects with a clear error before connecting |

## Testing Strategy

- Property tests (core, fast-check, `FC_NUM_RUNS` via the existing setup file): Properties 1 to 4. Titles start with the ID (`P2: ...`) or `Property n`, with the `// Feature: tool-identity, Property n: <title>` comment (`testing.md`).
- Example tests:
  - core: RFC 8785 vectors for canonicalize, taken from the RFC text (sections 3.2.2 and 3.2.3, appendix B); fingerprint known-answer test; identity examples per reason code.
  - gateway: `hashServerFiles` on a temp directory (sorted order, skipped directories, symlink rejection); CLI exit codes 0, 1, 2 with real temp files.
  - demo-servers: every tool through `Client` and `InMemoryTransport.createLinkedPair()`; both changeling modes; a hygiene test that scans `src/` for forbidden imports and `console.log`.
- Optional: a stdio smoke test that spawns `dist/crypt-files-stdio.js` with the SDK's stdio client.

## Security Considerations

- Default deny (invariant 1) applies later; here, anything that cannot be fingerprinted or identified returns an error, never a default id.
- No secrets: demo data is synthetic; nothing prints keys or tokens (invariant 5).
- `hashServerFiles` refuses symlinks so a link cannot point the hash at a different file than the one the server runs.
- Demo servers make no network calls and read no real files, so running them under Kiro cannot leak data.

## Dependencies

| Package | Dependency | Version |
|---|---|---|
| core | none new (`node:crypto` only) | |
| gateway | `@uninvited/core` | `workspace:*` |
| demo-servers | `@modelcontextprotocol/server`, `zod` | 2.4.0, 4.6.7 (exact) |
| demo-servers (dev) | `@modelcontextprotocol/client`, `@uninvited/core`, `@uninvited/gateway` | 2.4.0 (exact), `workspace:*` |
| all new (dev) | `typescript`, `vitest`, `@types/node` (and `fast-check` if needed) | `catalog:` |

## Decisions

1. **Canonicalization: own implementation (about 40 lines), not an npm package.** For JSON input, JCS is key sorting plus ECMAScript serialization, which `JSON.stringify` already provides. This is a security-relevant path, so a zero-dependency implementation with RFC vector tests avoids a supply-chain dependency and a package-recency check.
2. **Fingerprint covers only the five named fields.** `title`, `_meta`, and `icons` are ignored.
3. **Diff is top-level per field**, not a deep path diff. It shows old and new values of each changed field, which is enough evidence for "Not who you invited".
4. **Core is pure; file hashing is in gateway.** Core takes `FileDigest[]`.
5. **Remote identity = normalized URL + sorted tool fingerprints**, with a caveat code, rather than refusing remote servers.
6. **npx: reject `-p/-c` forms** instead of trying to parse them.
7. **No shared fast-check package** (no third package needs it).
8. **Description changeling self-triggers once after the first `read_file`** so a stdio run needs only an env var.
9. **Code changeling uses a directory copy plus a committed variant file**, hashed over the whole server directory.
10. **Runnable binaries come from `tsc` builds** because Node cannot resolve `.js`-suffixed imports to `.ts` sources.
