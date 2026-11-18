# Requirements Document

## Introduction

This spec adds the authority check to UnInvited: invitations (Biscuit capability tokens) that a holder can only narrow, resource-path normalization, session binding, a root-key store, a safe Biscuit loader that keeps stdout clean, the gateway check on every `tools/call`, and the `invite`, `narrow`, and `check` CLI commands. The design is in `design.md`.

## Glossary

- **Authority_Package**: `@uninvited/authority`, the package that holds all Biscuit code.
- **Authority**: the object returned by `createAuthority()` with `invite`, `narrow`, `authorize`, `serialize`, and `parse`.
- **Invitation**: a serialized Biscuit token (capability token) that grants tools, resource prefixes, and an expiry.
- **Root_Invitation**: an Invitation with only its authority block, signed by the Root_Key.
- **Root_Key**: the Ed25519 key pair in the Key_Store; `root.key` is private and `root.pub` is public.
- **Key_Store**: the directory holding the Root_Key, `~/.uninvited/` by default.
- **Normalizer**: the `normalizeResource` and `normalizePrefix` functions.
- **Resource**: the absolute POSIX path a tool call acts on.
- **Prefix**: a normalized Resource ending in `/`.
- **Loader**: `loadBiscuit` in `biscuit-loader.ts`, the only code that imports Biscuit.
- **Gateway**: `@uninvited/gateway`.
- **Authority_Check**: the gateway check built by `createAuthorityCheck`, passed to `decideCall`.
- **Resource_Mapping**: the `resources` config entry that names the argument holding a tool's Resource.
- **Session**: the identifier the Gateway supplies for the authenticated connection.
- **CLI**: the `uninvited` command (`runCli`).
- **Verdict**: `ALLOW` or `DENY`.

## Requirements

### Requirement 1: Resource normalization

**User Story:** As a gateway operator, I want every resource path checked before any policy runs, so that a path such as `/case/42/../../hr/x` cannot pass a prefix check.

#### Acceptance Criteria

1. WHEN the Normalizer receives an absolute POSIX path that has no dot segment, no empty segment, no backslash, no encoded separator, and no control character, THE Normalizer SHALL return `ok` with the path unchanged.
2. IF the input is empty, does not start with `/`, or is longer than 1024 characters, THEN THE Normalizer SHALL return `not_absolute` or `too_long`.
3. IF a segment equals `.` or `..`, or consists only of dots and spaces, THEN THE Normalizer SHALL return `dot_segment`.
4. IF the input contains `//` other than as one trailing `/`, THEN THE Normalizer SHALL return `empty_segment`.
5. IF the input contains a backslash, THEN THE Normalizer SHALL return `backslash`.
6. IF the input contains `%2f`, `%5c`, `%2e`, or `%25` in any letter case, THEN THE Normalizer SHALL return `encoded_separator`.
7. IF the input contains a character from U+0000 to U+001F or U+007F, THEN THE Normalizer SHALL return `control_char`.
8. THE Normalizer SHALL return the accepted path unchanged and never rewrite it.
9. FOR ALL Prefixes and generated paths, WHEN the Normalizer accepts the path and the path starts with the Prefix, THE path SHALL resolve to a location inside the Prefix directory (property NORM).

### Requirement 2: Root-key store

**User Story:** As a user, I want the root key kept in an owner-only location, so that no other local user can mint invitations.

#### Acceptance Criteria

1. WHEN `loadOrCreateRootKey` finds no `root.key` in the given directory, THE Key_Store SHALL create the directory, `root.key`, and `root.pub`, and return `created: true`.
2. WHEN `loadOrCreateRootKey` finds existing key files, THE Key_Store SHALL return the same key pair and `created: false`.
3. WHERE the platform is POSIX, THE Key_Store SHALL create the directory with mode `0700` and the files with mode `0600`.
4. IF a POSIX directory or file has group or other permission bits when loaded, THEN THE Key_Store SHALL throw `KeyStoreError` with code `perms` and return no key.
5. WHERE the platform is Windows, THE Key_Store SHALL restrict the directory with `icacls` to the current user before writing any key file.
6. IF `icacls` fails, THEN THE Key_Store SHALL throw `KeyStoreError` with code `acl` and write no key file.
7. IF `root.key` or `root.pub` does not hold a valid key, THEN THE Key_Store SHALL throw `KeyStoreError` with code `corrupt` and no key text in the message.
8. WHEN `loadRootPublicKey` is called, THE Key_Store SHALL read `root.pub` only and throw `missing` if it is absent.
9. THE Key_Store SHALL take the directory as a parameter in every function, so that tests use a temporary directory.

### Requirement 3: Invitation creation and serialization

**User Story:** As a user, I want to create a root invitation for chosen tools, paths, and a time limit, so that an agent receives only the authority I intend.

#### Acceptance Criteria

1. WHEN `invite` receives a valid specification, THE Authority SHALL return a Root_Invitation with one `right` fact per tool, one `prefix` fact per Prefix, and an expiry check.
2. IF the specification has no tools, no Prefixes, an `expiresAt` that is not in the future or is more than 365 days ahead, more than 64 tools, 16 Prefixes, or 64 fingerprints, or any malformed tool, Prefix, fingerprint, or session value, THEN THE Authority SHALL throw `InvitationError` with a code naming the field.
3. WHERE the specification has fingerprints, THE Authority SHALL add a check that the current tool fingerprint equals a bound fingerprint.
4. WHERE the specification has a session, THE Authority SHALL add a check that the request session equals it.
5. THE Authority SHALL bind every value that reaches Datalog as a parameter of a constant code text, never by string concatenation.
6. WHEN `serialize` is called, THE Authority SHALL return URL-safe base64 text of the Invitation.
7. WHEN `parse` receives text and the Root_Key public key, THE Authority SHALL return the Invitation after verifying every signature.
8. IF the text is truncated, altered, or signed by another key, THEN THE Authority SHALL throw `InvitationError` with code `token_invalid`.
9. THE Authority_Package SHALL write no token and no private key to any log, error message, or audit record.
10. FOR ALL generated Invitations and requests, `parse(serialize(token))` SHALL give the same `authorize` result as `token`.

### Requirement 4: Narrowing

**User Story:** As an agent holding an invitation, I want to hand on a narrower one, so that another agent receives no more authority than I choose.

#### Acceptance Criteria

1. WHEN `narrow` receives an Invitation and a specification, THE Authority SHALL return a new Invitation with exactly one block appended and leave the input Invitation usable and unchanged.
2. THE Authority SHALL put only checks and block-local facts in a narrowing block, and no fact that grants a right.
3. IF the narrowing specification sets no restriction field, or a field value is malformed, THEN THE Authority SHALL throw `InvitationError` with code `spec_empty` or a field code.
4. FOR ALL chains of narrowings over tools, Prefixes, expiry, and fingerprints, and all requests, WHEN the narrowed Invitation allows the request, THE parent Invitation SHALL allow it (property P1).
5. WHEN a block appended outside `narrow` claims a `right` or `prefix` fact, THE Authority SHALL ignore the claim and return the verdict the unmodified Invitation gives.
6. WHEN `narrow` receives `expiresAt` later than the parent expiry, THE Authority SHALL still deny requests after the parent expiry.
7. WHERE the specification has `delegatedTo`, THE Authority SHALL record it as an informational fact that does not change any verdict.

### Requirement 5: Authorization

**User Story:** As a gateway, I want one fail-closed function that decides whether an Invitation covers a call, so that every error becomes a denial.

#### Acceptance Criteria

1. WHEN `authorize` is called, THE Authority SHALL return `verdict`, `reason`, `blocks`, and the matched policy index on ALLOW.
2. WHEN the request passes validation and Biscuit allows it, THE Authority SHALL return `ALLOW` with reason `ok`.
3. IF the Normalizer rejects the resource, THEN THE Authority SHALL return `DENY` with reason `resource_invalid` without evaluating Biscuit.
4. IF the server, tool, session, or fingerprint is malformed or starts with `ed25519/`, THEN THE Authority SHALL return `DENY` with reason `request_invalid` without evaluating Biscuit.
5. IF Biscuit throws a `FailedLogic` value holding `Unauthorized` or `NoMatchingPolicy`, THEN THE Authority SHALL return `DENY` with reason `logic`.
6. IF Biscuit throws any other value, THEN THE Authority SHALL return `DENY` with reason `error` and not throw.
7. THE Authority SHALL call `authorizeWithLimits` with `max_time_micro` 1,000,000 by default.
8. WHEN the Invitation covers prefix `/case/42/`, THE Authority SHALL deny `/case/420/x` and `/case/42/../../hr/x`.
9. WHEN the request time is at or after the Invitation expiry, THE Authority SHALL return `DENY` with reason `logic`.

### Requirement 6: Session binding

**User Story:** As a user, I want an invitation tied to one session, so that a copied token is useless elsewhere.

#### Acceptance Criteria

1. WHILE an Invitation requires session S and the request session is S, THE Authority SHALL allow a request that the other checks allow.
2. IF an Invitation requires session S and the request session is absent or differs from S, THEN THE Authority SHALL return `DENY` with reason `logic`.
3. THE Gateway SHALL take the request session from its own connection setup and never from tool arguments.
4. WHEN the Gateway starts on stdio, THE Gateway SHALL use `UNINVITED_SESSION` as the session if it matches the session pattern, and otherwise generate 16 random bytes in hex once.
5. FOR ALL session pairs A and B with A different from B, an Invitation bound to A SHALL be denied for a request in session B and allowed in session A when the other checks allow it.

### Requirement 7: Safe Biscuit loading

**User Story:** As a gateway operator, I want Biscuit loaded without writing to stdout, so that the MCP JSON-RPC stream stays intact.

#### Acceptance Criteria

1. WHEN `loadBiscuit` is called, THE Loader SHALL redirect `console.log` and `process.stdout.write` to stderr during the import and restore both afterwards, including when the import fails.
2. THE Loader SHALL import Biscuit once and return the same cached promise on later calls.
3. WHEN the Gateway starts with authority required, THE Gateway SHALL finish loading Biscuit before it connects the stdio transport.
4. THE Authority_Package SHALL contain no runtime import of `@biscuit-auth/biscuit-wasm` outside `biscuit-loader.ts`, and THE Gateway SHALL contain no reference to it.
5. WHEN a test loads Biscuit and starts a gateway in-process, THE process SHALL make zero calls to `process.stdout.write` and the noise SHALL reach stderr.
6. WHEN a child Node process imports the built Authority_Package and calls `createAuthority()`, THE child SHALL write zero bytes to stdout.
7. IF the import fails, THEN THE Loader SHALL reject with `LoaderError` and THE Gateway SHALL deny every call with `authority_unavailable`.

### Requirement 8: Gateway authority check

**User Story:** As a user, I want every tool call to pass both the pinned-identity check and the invitation check, so that a changed tool or an uncovered call is blocked.

#### Acceptance Criteria

1. THE Gateway config SHALL accept `authority` with value `required` or `off`, default `required`, and `resources` mapping alias, tool, and `{ arg }`, and reject unknown keys and unknown aliases.
2. WHILE authority is `required`, THE Gateway SHALL forward a `tools/call` only when the identity check and the Authority_Check both allow it.
3. IF the called tool has no Resource_Mapping, THEN THE Authority_Check SHALL deny with `tool_unmapped`.
4. IF the mapped argument is absent or not a string, THEN THE Authority_Check SHALL deny with `resource_missing`.
5. IF no token is available, THEN THE Authority_Check SHALL deny with `token_missing`.
6. IF the token is over 16 KiB, cannot be parsed, or fails the signature check, THEN THE Authority_Check SHALL deny with `token_invalid`.
7. WHEN the Gateway starts, THE Gateway SHALL read the token from `UNINVITED_TOKEN` once and pass the current tool fingerprint and the session with each request.
8. IF authority is `required` and no Authority_Check is available because the public key is missing, the load failed, or none was passed to `createGateway`, THEN THE Gateway SHALL deny the call with `authority_unavailable`.
9. WHERE authority is `off`, THE Gateway SHALL run the identity check only.
10. IF the Authority_Check throws, THEN THE Gateway SHALL deny with `authority_error`.
11. FOR ALL sequences of list, call, tool-change, approve, and token-change events, THE Gateway SHALL forward a call only when the pin is approved and unchanged and the current token allows the tool (property P3).

### Requirement 9: Audit and denial reporting

**User Story:** As a user, I want each denial to say which layer refused and why, without leaking secrets.

#### Acceptance Criteria

1. WHEN the Authority_Check runs, THE Gateway SHALL include `authority` with verdict, reason, and block count in the audit event of the call.
2. THE Gateway SHALL write no token, private key, or argument value to the audit log or stderr.
3. WHEN a call is denied by the Authority_Check, THE Gateway SHALL return an `isError` result whose text names the reason code and no resource value.
4. IF the reason is `token_missing`, THEN THE Gateway SHALL include the hint to set `UNINVITED_TOKEN` in the denial text.

### Requirement 10: CLI

**User Story:** As a user, I want commands to create, narrow, and test invitations, so that I can set up and demonstrate the authority check.

#### Acceptance Criteria

1. WHEN `invite` receives `--tools`, at least one `--prefix`, and `--expires` such as `1h`, THE CLI SHALL print the token and a newline on stdout and exit 0.
2. WHEN `narrow <token>` receives at least one restriction flag, THE CLI SHALL print the narrowed token and exit 0.
3. WHEN `check <token> <tool> <path>` runs, THE CLI SHALL print `ALLOW` or `DENY <reason>` with the block count, and exit 0 for ALLOW and 1 for DENY.
4. IF an argument is unknown, missing, or invalid, or the token cannot be parsed, THEN THE CLI SHALL print one message on stderr, print nothing on stdout, and exit 2.
5. IF the Key_Store fails, Biscuit cannot be loaded, or `narrow` or `check` finds no `root.pub`, THEN THE CLI SHALL print one message on stderr and exit 3.
6. THE CLI SHALL take the Key_Store directory from `--key-dir` and otherwise from `defaultKeyDir()`.
7. THE CLI SHALL print only the token and a newline on stdout for `invite` and `narrow`, and never print a private key.
