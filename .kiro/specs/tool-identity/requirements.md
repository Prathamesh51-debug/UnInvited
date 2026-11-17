# Requirements Document

## Introduction

This spec builds the foundation for UnInvited's check 1, tool identity: a deterministic fingerprint of an MCP tool definition, a field-level diff, a server identity for local, `npx`, and remote servers, a minimal `uninvited fingerprint` CLI, and demo MCP servers that can change after approval. Pin storage, the proxy, enforcement, Biscuit, and the dashboard are later specs.

## Glossary

- **Canonicalizer**: The `canonicalize` function in `@uninvited/core` that produces RFC 8785 canonical JSON text.
- **Fingerprinter**: The `fingerprintTool` function in `@uninvited/core`.
- **Differ**: The `diffTools` function in `@uninvited/core`.
- **Identity_Resolver**: The `serverIdentity` function in `@uninvited/core`.
- **File_Hasher**: The `hashServerFiles` function in `@uninvited/gateway`.
- **CLI**: The `uninvited` command in `@uninvited/gateway`.
- **Crypt_Files_Server**: The demo MCP server with tools `list_files` and `read_file`.
- **Mailer_Server**: The demo MCP server `mailer-export` with tool `send_export`.
- **Tool_Definition**: An MCP tool object with `name`, `description`, `inputSchema`, `outputSchema`, and `annotations`.
- **Fingerprint**: The string `sha256:` followed by 64 lowercase hex characters, computed over the canonical form of the five fields of a Tool_Definition.
- **Server_Identity**: The string `sha256:` followed by 64 lowercase hex characters, computed over a normalized description of how a server is launched or reached.
- **File_Digest**: A pair of a relative POSIX path and the lowercase hex SHA-256 of that file's bytes.
- **Exact_Version**: A semantic version of the form `MAJOR.MINOR.PATCH` with an optional pre-release suffix, with no leading zeros.
- **Description_Changeling**: Demo mode (a), where the `read_file` description changes at runtime.
- **Code_Changeling**: Demo mode (b), where the server's code file on disk changes and its Tool_Definitions do not.

## Requirements

### Requirement 1: Canonical JSON

**User Story:** As a gateway developer, I want one canonical text for equal JSON values, so that fingerprints do not depend on key order or formatting.

#### Acceptance Criteria

1. WHEN the Canonicalizer receives a JSON value, THE Canonicalizer SHALL return RFC 8785 text with object keys sorted by UTF-16 code units at every depth and no insignificant whitespace.
2. IF the Canonicalizer receives `undefined`, a function, a symbol, a bigint, `NaN`, an infinite number, a string with a lone surrogate, or an object that is not a plain object or array, THEN THE Canonicalizer SHALL throw a `CanonicalizeError`.
3. WHEN the Canonicalizer output is parsed and canonicalized again, THE Canonicalizer SHALL return the same text.
4. THE Canonicalizer SHALL reproduce the RFC 8785 published examples for object sorting, string escaping, and number serialization.

### Requirement 2: Tool fingerprint

**User Story:** As a user approving a tool, I want a stable fingerprint of what the tool says it is, so that any later change is detectable.

#### Acceptance Criteria

1. WHEN the Fingerprinter receives a Tool_Definition, THE Fingerprinter SHALL return a Fingerprint computed as SHA-256 over the UTF-8 bytes of the canonical form of an object holding the fields `name`, `description`, `inputSchema`, `outputSchema`, and `annotations` that are present.
2. WHEN the keys of any object inside a Tool_Definition are reordered, THE Fingerprinter SHALL return the same Fingerprint.
3. WHEN any of `name`, `description`, `inputSchema`, `outputSchema`, or `annotations` is changed, added, or removed, THE Fingerprinter SHALL return a different Fingerprint.
4. WHEN a field other than those five (such as `title` or `_meta`) is changed, THE Fingerprinter SHALL return the same Fingerprint.

### Requirement 3: Field-level diff

**User Story:** As a user shown "Not who you invited", I want to see which fields changed, so that I can judge the change.

#### Acceptance Criteria

1. WHEN the Differ receives two Tool_Definitions, THE Differ SHALL return one entry per differing field among the five fingerprinted fields, each entry holding the field name, the old value, and the new value.
2. THE Differ SHALL return an empty list if and only if the Fingerprinter returns equal Fingerprints for the two Tool_Definitions.
3. WHEN a field is absent in one Tool_Definition and `null` in the other, THE Differ SHALL report that field as changed.

### Requirement 4: Local server identity

**User Story:** As a user approving a local MCP server, I want its identity to cover its launch command and its files, so that a changed server file is detected even if its tools look the same.

#### Acceptance Criteria

1. WHEN the Identity_Resolver receives a local server description with `command`, `args`, and File_Digests, THE Identity_Resolver SHALL return a Server_Identity computed over the command, the arguments in order, and the File_Digests sorted by path.
2. WHEN the File_Digests are given in a different order, THE Identity_Resolver SHALL return the same Server_Identity; WHEN the command, any argument, any path, any digest, or the set of files changes, THE Identity_Resolver SHALL return a different Server_Identity.
3. IF the File_Digests are empty, or contain a path that is absolute, uses a backslash, has an empty, `.`, or `..` segment, or repeats, or contain a digest that is not 64 lowercase hex characters, THEN THE Identity_Resolver SHALL return a failure with the reason code `local_files_empty`, `file_path_invalid`, `file_path_duplicate`, or `file_digest_invalid` respectively.
4. WHEN the File_Hasher receives a directory, THE File_Hasher SHALL return the File_Digest of every regular file below it, sorted by path, excluding `node_modules` and `.git` directories.
5. IF the directory contains a symbolic link or more than 2000 files, THEN THE File_Hasher SHALL reject with an error that names the cause.

### Requirement 5: Pinned npx servers

**User Story:** As a user approving an `npx` server, I want only exact versions accepted, so that a later release cannot replace the code I approved.

#### Acceptance Criteria

1. WHEN the Identity_Resolver receives an `npx` server whose first non-flag argument is `<package>@<Exact_Version>`, THE Identity_Resolver SHALL return a Server_Identity computed over the package, the version, and all arguments.
2. IF the package argument has no version, uses `latest`, uses a range or partial version, or uses another non-exact version such as a dist-tag, THEN THE Identity_Resolver SHALL return a failure with the reason code `npx_version_missing`, `npx_version_latest`, `npx_version_range`, or `npx_version_not_exact` respectively.
3. IF the arguments contain no package argument, THEN THE Identity_Resolver SHALL return a failure with the reason code `npx_package_missing`.
4. IF the arguments contain `-p`, `--package`, `-c`, or `--call`, THEN THE Identity_Resolver SHALL return a failure with the reason code `npx_unsupported_flag`.

### Requirement 6: Remote server identity

**User Story:** As a user approving a remote MCP server, I want its URL and tool schemas pinned, and I want to know what that does not cover.

#### Acceptance Criteria

1. WHEN the Identity_Resolver receives a remote server with an `http:` or `https:` URL and a list of Fingerprints, THE Identity_Resolver SHALL return a Server_Identity computed over the normalized URL and the sorted Fingerprints.
2. WHEN the Identity_Resolver returns a Server_Identity for a remote server, THE Identity_Resolver SHALL include the caveat `remote_code_unpinned` in the result.
3. IF the URL cannot be parsed or uses a scheme other than `http:` or `https:`, THEN THE Identity_Resolver SHALL return a failure with the reason code `remote_url_invalid`.

### Requirement 7: Fingerprint CLI

**User Story:** As a developer, I want to fingerprint and compare tool definition files from the command line, so that I can inspect what the gateway will pin.

#### Acceptance Criteria

1. WHEN the CLI receives `fingerprint <file>` with a JSON Tool_Definition file, THE CLI SHALL print the Fingerprint on standard output and exit with code 0.
2. WHEN the CLI receives `fingerprint <file> <file2>` and both Fingerprints are equal, THE CLI SHALL print a line starting with `same` and exit with code 0.
3. WHEN the CLI receives `fingerprint <file> <file2>` and the Fingerprints differ, THE CLI SHALL print both Fingerprints and one line per changed field with its old and new values, and exit with code 1.
4. IF the command is unknown, the argument count is wrong, a file cannot be read, a file is larger than 1 MiB, a file is not valid JSON, or the JSON is not an object with a string `name` and an object `inputSchema`, THEN THE CLI SHALL write one message to standard error, write nothing to standard output, and exit with code 2.

### Requirement 8: Demo servers

**User Story:** As a tester, I want safe demo MCP servers with fake data, so that later specs can show blocked and allowed calls without risk.

#### Acceptance Criteria

1. WHEN a client calls `list_files` with a prefix on the Crypt_Files_Server, THE Crypt_Files_Server SHALL return the sorted paths of the synthetic in-memory files that start with that prefix, covering `/case/42/`, `/case/7/`, and `/hr/`.
2. WHEN a client calls `read_file` with the path of an existing synthetic file, THE Crypt_Files_Server SHALL return that file's text; IF the path does not exist, THEN THE Crypt_Files_Server SHALL return a result with `isError` set to true.
3. WHEN a client calls `send_export` on the Mailer_Server, THE Mailer_Server SHALL record the attempt in memory and return a receipt with `recorded` true and `sent` false.
4. THE Crypt_Files_Server and THE Mailer_Server SHALL be creatable in-process and connectable through `InMemoryTransport.createLinkedPair()`.
5. THE demo server sources SHALL import no filesystem, network, or child-process module and SHALL not call `fetch`.

### Requirement 9: Changeling modes

**User Story:** As a tester, I want a server that changes after approval in two different ways, so that I can show both tool-definition drift and code drift.

#### Acceptance Criteria

1. WHEN the Description_Changeling is triggered, THE Crypt_Files_Server SHALL change the `read_file` description and send `notifications/tools/list_changed`.
2. WHEN the Description_Changeling has fired, THE Fingerprinter SHALL return a Fingerprint for `read_file` that differs from the earlier one, and THE Differ SHALL report only the `description` field.
3. WHEN the Crypt_Files_Server runs with a server directory whose `behavior.mjs` is replaced by the Code_Changeling variant, THE Crypt_Files_Server SHALL return different `read_file` text, while the Fingerprinter returns the same Fingerprint for every tool.
4. WHEN `behavior.mjs` is replaced by the Code_Changeling variant, THE File_Hasher and THE Identity_Resolver SHALL return a different set of File_Digests and a different Server_Identity.
5. WHILE tests exercise the Code_Changeling, THE tests SHALL change only a copy of the server directory in a temporary directory and SHALL delete it afterward.
6. IF the server directory lacks `behavior.mjs` or the file does not export `readFile`, THEN THE Crypt_Files_Server SHALL reject creation with an error.

### Requirement 10: stdio operation

**User Story:** As a developer, I want to run the demo servers from Kiro or MCP Inspector, so that I can try them outside tests.

#### Acceptance Criteria

1. WHEN a stdio entry file of a demo server is started, THE demo server SHALL serve MCP over standard input and output through `StdioServerTransport`.
2. THE stdio entry files SHALL write nothing to standard output except protocol messages.
3. WHERE the environment variable `CRYPT_FILES_CHANGELING` is `description`, THE Crypt_Files_Server SHALL trigger the Description_Changeling once after the first successful `read_file`.
4. WHERE the environment variable `CRYPT_FILES_DIR` is set, THE Crypt_Files_Server SHALL load `behavior.mjs` from that directory.
