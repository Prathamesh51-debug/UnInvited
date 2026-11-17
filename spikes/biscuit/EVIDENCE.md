Biscuit box start: 2026-11-17T13:57:52.7866900+05:30
Biscuit box restart (task 8.2): 2026-11-17T15:59:26.8855609+05:30 - the original box was used up by task 8.1's source research and a cancelled run, not by Biscuit failures.

# Biscuit spike evidence

Evidence log for the Biscuit spike (DR-1, DR-3). Each entry has an ID (E1, E2, ...), the date, the exact command, and an output excerpt. Terminal output is copied without the `(base)` line that the conda prompt adds.

## E1: Version, install, and API notes (2026-11-17, task 8.1)

### Version check

Command (in `d:\Kiroween`):

```powershell
npm view @biscuit-auth/biscuit-wasm dist-tags
```

Output:

```text
{ latest: '0.6.0', next: '0.6.0-beta.2' }
```

More facts from `npm view @biscuit-auth/biscuit-wasm repository`, `npm view @biscuit-auth/biscuit-wasm@0.6.0 gitHead`, and `npm view @biscuit-auth/biscuit-wasm time --json`:

- Repository: `git+https://github.com/eclipse-biscuit/biscuit-wasm.git`.
- 0.6.0 `gitHead`: `69c8b2a595b75d30dfee313c90d9407a77c2eb11` (commit "fix: update changelog (#59)", 2025-09-26). The repository has no `0.6.0` tag (its newest tag is `0.6.0-beta.2`), so all repository files below were read at this commit. `main` is 6 commits ahead of it.
- Published: 0.6.0 on `2025-09-26T16:15:58.259Z`, 0.6.0-beta.2 on `2025-09-25T22:17:16.988Z`. License Apache-2.0.

### Install

Command (in `d:\Kiroween`):

```powershell
$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'; pnpm --filter @uninvited/spikes add @biscuit-auth/biscuit-wasm@0.6.0 --save-exact
```

Output excerpt (exit code 0):

```text
Progress: resolved 93, reused 0, downloaded 0, added 0, done
.                                        |   +1
Done in 3.8s using pnpm v10.34.9
```

- No warning about ignored build scripts, so design E11 did not apply and `onlyBuiltDependencies` is unchanged.
- `spikes/package.json` keeps `"@biscuit-auth/biscuit-wasm": "0.6.0"` under `dependencies`. `pnpm-lock.yaml` has a `spikes` importer with specifier `0.6.0`, version `0.6.0`, and the package entry `engines: {node: '>=22.0.0'}`.
- `pnpm --filter @uninvited/spikes list --depth 0` lists `@biscuit-auth/biscuit-wasm@0.6.0` (dependency) and `@types/node@24.19.2`, `fast-check@4.10.2`, `typescript@7.0.2`, `vitest@5.1.0` (devDependencies).
- Isolation: `Test-Path` gives `False` for `node_modules\@biscuit-auth` (root) and `packages\core\node_modules\@biscuit-auth`, and `True` for `spikes\node_modules\@biscuit-auth\biscuit-wasm`.
- `pnpm --filter @uninvited/spikes typecheck` (`tsc --noEmit -p tsconfig.json`) exits 0.

### Files read

- Installed package (`spikes/node_modules/@biscuit-auth/biscuit-wasm/`): `package.json`, `README.md`, `module/biscuit.d.ts`, `module/biscuit.js`, the generated glue `module/biscuit_bg.js`, and `module/snippets/*/inline0.js` (each exports `performance_now()`).
- biscuit-wasm repository at the `gitHead` commit: `examples/node/index.js`, `examples/node/express.js`, `examples/node/package.json`, `src/lib.rs`, `src/authorizer.rs`, `src/builder.rs`, `src/crypto.rs`, `Cargo.toml`, and `Cargo.lock` (which locks biscuit-auth 6.0.0, biscuit-parser 0.2.0, serde-wasm-bindgen 0.6.5, and wasm-bindgen 0.2.104).
- biscuit-rust repository: `biscuit-auth/src/error.rs`, `src/datalog/mod.rs`, `src/token/authorizer.rs`, and `src/token/builder/authorizer.rs` at tag `biscuit-auth-6.0.0`, and `biscuit-parser/src/parser.rs` at tag `biscuit-parser-0.2.0`.

Package layout (from the installed `package.json`): `"type": "module"`, `"exports": { "import": "./module/biscuit.js" }` with no `require` condition (so CommonJS `require` cannot load it, although the README says the package ships CommonJS), `"types": "module/biscuit.d.ts"`, and `engines.node` `>=22.0.0`. `module/biscuit.js` line 1 is `import * as wasm from "./biscuit_bg.wasm";` and line 5 is `wasm.__wbindgen_start();`. The README says Node must be started with `--experimental-wasm-modules`, and `examples/node/package.json` runs `node --experimental-wasm-modules index.js`.

### API calls the spike will use

Line numbers refer to `module/biscuit.d.ts` in the installed package.

| Call | Declaration | Behavior from the source | Use in `examples/node/index.js` |
|---|---|---|---|
| `new KeyPair(SignatureAlgorithm.Ed25519)` | line 260 `constructor(algorithm: SignatureAlgorithm)`; lines 4-7 `enum SignatureAlgorithm { Ed25519 = 0, Secp256r1 = 1 }` | `biscuit_bg.js` calls `wasm.keypair_new(algorithm)`. At runtime `SignatureAlgorithm` is a frozen object, so using it needs no enum syntax in our code. | Not used. The example loads a private key that is hard-coded in its source (`PrivateKey.fromString("ed25519-private/...")`, then `KeyPair.fromPrivateKey`). The spike generates a new key pair on every run instead. |
| `keyPair.getPrivateKey()`, `keyPair.getPublicKey()` | lines 262-263 | `PrivateKey.toString()` returns the private key as hex, so it must never be printed. | `root.getPrivateKey()`, `root.getPublicKey()` |
| `` biscuit`...` `` returns `BiscuitBuilder` | line 459 | `biscuit.js` line 167: `Biscuit.builder()` passed to `tagged()` | `` biscuit`user(${id});` `` |
| `BiscuitBuilder.build(root: PrivateKey): Biscuit` | line 164 | Consumes the builder. | `biscuitBuilder.build(root.getPrivateKey())` |
| `` block`...` `` returns `BlockBuilder` | line 469 | `biscuit.js` line 172: `Biscuit.block_builder()` passed to `tagged()` | `` block`check if user($u)` `` |
| `Biscuit.appendBlock(block: BlockBuilder): Biscuit` | line 102 | `src/lib.rs` `append` signs the new block with a fresh Ed25519 key pair. It borrows the token and the block builder, so the root token stays usable afterwards (needed for `withForgedRight(rootToken, ...)`). | `` .appendBlock(block`check if user($u)`) `` |
| `Biscuit.toBase64(): string` | line 134 | URL-safe base64. Never print it (Requirement 12.9). | `token.toBase64()` (the example prints it) |
| `Biscuit.fromBase64(data: string, root: PublicKey): Biscuit` | line 125 | `src/lib.rs` `from_base64` calls `biscuit::Biscuit::from_base64(data, root.0)`, which checks the signatures. | `Biscuit.fromBase64(serializedToken, root.getPublicKey())` |
| `` authorizer`...` `` returns `AuthorizerBuilder` | line 479 | `biscuit.js` line 177: `new AuthorizerBuilder()` passed to `tagged()` | `` authorizer`allow if user(${id})` `` |
| `AuthorizerBuilder.buildAuthenticated(token: Biscuit): Authorizer` | line 40 | Consumes the builder and borrows the token, so one token serves many authorizers. In biscuit-auth 6.0.0 `build_inner` only loads the blocks, facts, and rules; the Datalog run inside it is commented out. | `.buildAuthenticated(parsedToken)` |
| `Authorizer.authorize(): number` | line 21 | Returns the index of the matching allow policy and throws on failure (see "Errors" below). | Not used; the example calls `authorizeWithLimits`. |
| `Authorizer.authorizeWithLimits(limits: any): number` | line 22 | `src/authorizer.rs` reads `{ max_facts?, max_iterations?, max_time_micro? }` (see "Limits" below). Only for design E6 or risk R11. | `auth.authorizeWithLimits({ max_facts: 10, max_iterations: 0, max_time_micro: 10000 })` |

Typing note: line 36 declares `export class AuthorizerBuilder` and line 394 declares `export type AuthorizerBuilder = Authorizer | ((req: any) => Authorizer);` for `middleware`. Keep `skipLibCheck`, never write the name `AuthorizerBuilder` as a type, and let inference type the `authorizer` template result (design E10).

Not used by the spike: `init()` (line 3), because it is the module's `#[wasm_bindgen(start)]` function (`src/lib.rs`) and already ran on import; `middleware` (an Express helper); third-party blocks; `query` and `queryWithLimits`.

### Parameter binding (security invariant 10)

Question: do the `biscuit`, `block`, and `authorizer` tagged templates bind `${value}` as a Datalog parameter, or splice it into the source text?

`module/biscuit.js` lines 130-165 (`biscuit`, `block`, and `authorizer` all call this function):

```js
function tagged(builder) {
  return (strings, ...values) => {
    let code = "";
    for (let i = 0; i < strings.length; i++) {
      code += strings[i];
      if (i < values.length) {
        code += `{param_${i}}`;
      }
    }

    const termParameters = Object.fromEntries(
      values.map((v, i) => {
        return [`param_${i}`, prepareTerm(v)];
      })
    );

    const isKeyParam = (v) => {
      return (
        (typeof v === "string" && v.startsWith("ed25519/")) ||
        v.toDatalogParameter
      );
    };

    const keyParameters = Object.fromEntries(
      values
        .map((v, i) => [i, v])
        .filter(([i, v]) => isKeyParam(v))
        .map(([i, v]) => {
          return [`param_${i}`, prepareTerm(v)];
        })
    );

    builder.addCodeWithParameters(code, termParameters, keyParameters);
    return builder;
  };
}
```

Answer: **bound as parameters.** The Datalog source receives only the placeholder `{param_<i>}`, and the value travels in a separate map to `addCodeWithParameters`. The Rust side parses first and binds second:

- `src/authorizer.rs` `add_code_with_parameters` deserializes the map into `HashMap<String, Term>` and calls biscuit-auth's `code_with_params(source, parameters, scope_parameters)`.
- biscuit-auth 6.0.0 `AuthorizerBuilder::code_with_params` runs `parse_source(source)` on the placeholder text, then calls `set(name, value)` on every parsed fact, rule, check, and policy. Parameters that a statement does not use are skipped. A placeholder left without a value is an error.
- A JS string becomes `Term::Str` (`src/builder.rs`, `TermVisitor::visit_str`), and `prepareTerm` returns strings unchanged.
- The parser reads `{name}` as a parameter term (`biscuit-parser` 0.2.0 `parser.rs`: `fn parameter`, listed first in both `fn term` and `fn term_in_fact`).

So a value containing `"`, `)`, or `;` stays inside one string term and cannot add facts, rules, checks, or policies. Rules for task 8.2:

- Write `${value}` bare, as in `resource(${path})`. Inside quotes (`resource("${path}")`) the placeholder becomes literal string text and the value is never used.
- Caveat (read from the source, not run yet): `isKeyParam` also sends every string that starts with `ed25519/` to the scope (public key) parameters. `add_code_with_parameters` reads those with `serde_wasm_bindgen::from_value(scope_parameters).unwrap()`, and `PublicKeyVisitor` (`src/crypto.rs`) rejects anything after `ed25519/` that is not a valid key in hex. A request value such as `ed25519/x` would therefore make Rust panic. The panic hook prints the panic on stderr, and the call throws a non-logic error, so the request is denied with reason `error` instead of `logic`. This is not an injection, but for such strings it breaks the "ALLOW or Logic_Denial" rule of Requirement 12.13. Scenario paths start with `/`, so the scenario never hits it. If a later task needs the guarantee, it can call `builder.addCodeWithParameters(code, { path }, {})` directly with empty scope parameters. Tasks 8.2 or 8.8 can confirm the behavior.
- Values that are `null` or `undefined` throw a `TypeError` inside `isKeyParam` (`v.toDatalogParameter`). A non-integer number cannot become a `Term` and hits the same `unwrap()`.

### Errors thrown on authorization failure

`src/authorizer.rs`:

```rust
const DEFAULT_TIMEOUT: Duration = Duration::from_millis(20);
// ...
    pub fn authorize(&mut self) -> Result<usize, JsValue> {
        self.0
            .authorize_with_limits(biscuit::datalog::RunLimits {
                max_time: DEFAULT_TIMEOUT,
                ..Default::default()
            })
            .map_err(|e| serde_wasm_bindgen::to_value(&e).unwrap())
    }
```

The glue in `biscuit_bg.js` (`authorize()`) ends with `throw takeObject(r1);`. So `authorize()` throws a **plain object, not an `Error`**: the `biscuit_auth::error::Token` value converted by `serde_wasm_bindgen::to_value`. Its serde derive (`error.rs`, feature `serde-error`, enabled in `Cargo.toml`) uses serde's default externally tagged form, so the variant name is the object's only key:

- Logic failures: `{ FailedLogic: <Logic> }`, where `Logic` is `{ Unauthorized: { policy, checks } }`, `{ NoMatchingPolicy: { checks } }`, `{ InvalidBlockRule: [id, rule] }`, or `"AuthorizerNotEmpty"`. `policy` is `{ Allow: <index> }` or `{ Deny: <index> }`, and each entry of `checks` is `{ Block: { block_id, check_id, rule } }` or `{ Authorizer: { check_id, rule } }`.
- Expected for the attenuated token on `/hr/salaries.csv` (to be confirmed in task 8.2): `{ FailedLogic: { Unauthorized: { policy: { Deny: 1 }, checks: [ { Block: { block_id: 1, check_id: 0, rule: "check if resource($path), $path.starts_with(\"/case/42/\")" } } ] } } }`, because the allow policy does not match, `deny if true` is policy 1, and the block 1 check fails.
- Other errors: `{ RunLimit: "Timeout" }` (or `"TooManyFacts"`, `"TooManyIterations"`), `{ Language: ... }` for Datalog parse and parameter errors, `{ Format: ... }`, `{ Execution: ... }`, `{ ConversionError: ... }`, `{ Base64: ... }`, and the bare strings `"InternalError"`, `"AppendOnSealed"`, and `"AlreadySealed"` (unit variants).
- The templates, `buildAuthenticated`, `appendBlock`, and `fromBase64` throw the same kind of object. A Rust panic ends in a wasm trap, which JS sees as a `WebAssembly.RuntimeError` (an `Error`).

For task 8.2: the design's `'FailedLogic' in error` test matches this shape, and everything else is `error`. `JSON.stringify(error)` works for the detail text. Keep the `typeof error === 'object' && error !== null` guard, because some variants are bare strings.

### Limits (risk R11)

- `authorize()` runs with `max_time` 20 ms (`DEFAULT_TIMEOUT` above). `max_facts` 1000 and `max_iterations` 100 come from biscuit-auth's `RunLimits::default()` (`datalog/mod.rs`), whose own `max_time` is 1 ms. That 1 ms is the value the 0.4 guide shows.
- In biscuit-auth 6.0.0 `Authorizer::authorize_with_limits(limits)` (`token/authorizer.rs`) first calls `self.run()`, which evaluates rules with the AuthorizerBuilder's own limits (`RunLimits::default()`, so 1 ms; biscuit-wasm gives JS no way to change them). It then applies `limits` (20 ms) to the checks and policies. `World::run_with_limits` stops as soon as an iteration adds no new facts, before its time check. The spike's Datalog has no rules, so the 1 ms rule phase cannot time out, and only the 20 ms budget for checks and policies applies.
- `authorizeWithLimits({ max_facts, max_iterations, max_time_micro })`: every field is optional. A missing `max_time_micro` means 20 ms, and missing counts fall back to 1000 and 100. The Rust struct does not deny unknown fields, so a misspelled key such as `max_time` is silently ignored. The budget applies only to the checks and policies phase.

### Extra note: plain-Node load check (not the spike)

Command (in `d:\Kiroween\spikes`, PowerShell, with each line tagged by its stream):

```powershell
& node -e "import('@biscuit-auth/biscuit-wasm').then((m) => console.log(process.version + ' loaded, exports: ' + Object.keys(m).sort().join(' ')))" 2>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { "[stderr] $_" } else { "[stdout] $_" } }; "exit=$LASTEXITCODE"
```

Output (the module also re-exports about 100 internal `__wbg_*` and `__wbindgen_*` glue functions; they are replaced by `...` here):

```text
[stdout] biscuit-wasm loading
[stdout] v24.11.1 loaded, exports: Authorizer AuthorizerBuilder Biscuit BiscuitBuilder BlockBuilder Check Fact KeyPair Policy PrivateKey PublicKey Rule SignatureAlgorithm ThirdPartyBlock ThirdPartyRequest ... authorizer biscuit block bytesToHex check fact init middleware policy prepareTerm rule
[stderr] (node:34176) ExperimentalWarning: Importing WebAssembly module instances is an experimental feature and might change at any time
[stderr] (Use `node --trace-warnings ...` to show where the warning was created)
exit=0
```

- Node 24.11.1 loads the package without `--experimental-wasm-modules`. Task 8.2 still records the `pnpm spike` runs as E2.
- Node prints an `ExperimentalWarning` on **stderr**.
- Importing the package prints `biscuit-wasm loading` on **stdout**: the start function `init()` in `src/lib.rs` calls `log("biscuit-wasm loading")`, which is bound to `console.log`. It also installs `wasm_logger` and `console_error_panic_hook`, so Rust log output and panic messages go to the console. The spike CLI's first line will be this message. An MCP stdio server that imports Biscuit would write it into the JSON-RPC stream on stdout, so later tasks must handle it (input for DR-3).

### Timing

The install finished at 14:02:18 (minute 4 of the box). The last `Get-Date -Format o` before E1 was written gave `2026-11-17T15:28:25.3418588+05:30`, minute 90 of the box. Reading the typings, the glue code, and the Rust sources took the rest of that time. By wall clock the box is past minute 60 and minute 75 before task 8.2 starts.

Second run of task 8.1 (the first run was cancelled near the end): `Get-Date -Format o` gave `2026-11-17T15:52:48.3781797+05:30` when this line was written, minute 114 of the box.

## E2: Spike CLI on plain Node and the Node flag check (2026-11-17, task 8.2)

The orchestrator restarted the Biscuit box for this task at 15:59:26 (line 2 of this file) because task 8.1's source research and a cancelled run had used up the original box without any Biscuit failure, so every "minute" in this entry counts from that restart.

### Code

- `spikes/biscuit/scenario.ts`: `createSpikeTokens`, `withForgedRight`, `authorizeRead`, and the error classification, from design C6 with the calls listed in E1.
- `spikes/biscuit/cli.ts`: the design's CLI; only the comments differ.
- Changes from the design sketch:
  - `authorizeRead` calls `authorizeWithLimits({ max_time_micro: 1_000_000 })` instead of `authorize()` (see run 1).
  - A thrown value counts as `logic` only if it is `{ FailedLogic: { Unauthorized: ... } }` or `{ FailedLogic: { NoMatchingPolicy: ... } }`. The sketch accepted any `FailedLogic`, which also covers `InvalidBlockRule` (an invalid rule inside a token block) and `"AuthorizerNotEmpty"`. Those two now count as `error`.
  - The detail text is `<name>: <message>` for an `Error` and `JSON.stringify(value)` otherwise. It is built inside a `try` (falling back to `String(value)`, then to a fixed text), so describing an odd thrown value cannot make `authorizeRead` throw. The 300-character cap is kept.
- `pnpm --filter @uninvited/spikes typecheck` exited 0 for the first version (16:04:16) and again after the fix (16:18:34).

### Run 1: `pnpm spike` without the flag (16:04:22, minute 5)

Command (in `d:\Kiroween`, with each line tagged by its stream):

```powershell
$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'; Get-Date -Format o; node --version; & pnpm spike 2>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { "[stderr] $_" } else { "[stdout] $_" } }; "exit=$LASTEXITCODE"
```

Output (`ΓÇë` is the thin space U+2009 in pnpm's error labels, shown in the console's OEM code page):

```text
2026-11-17T16:04:22.9841024+05:30
v24.11.1
[stdout] 
[stdout] > uninvited@0.0.0 spike D:\Kiroween
[stdout] > pnpm --filter @uninvited/spikes spike
[stdout] 
[stdout] 
[stdout] > @uninvited/spikes@0.0.0 spike D:\Kiroween\spikes
[stdout] > node biscuit/cli.ts
[stdout] 
[stdout] biscuit-wasm loading
[stdout] DENY   crypt-files/read_file /case/42/notes.md  (error: {"RunLimit":"Timeout"})
[stdout] DENY   crypt-files/read_file /hr/salaries.csv  (logic: {"FailedLogic":{"Unauthorized":{"policy":{"Deny":1},"checks":[{"Block":{"block_id":1,"check_id":0,"rule":"check if resource($path), $path.starts_with(\"/case/42/\")"}}]}}})
[stderr] (node:20880) ExperimentalWarning: Importing WebAssembly module instances is an experimental feature and might change at any time
[stderr] (Use `node --trace-warnings ...` to show where the warning was created)
[stdout] D:\Kiroween\spikes:
[stdout] ΓÇëERR_PNPM_RECURSIVE_RUN_FIRST_FAILΓÇë @uninvited/spikes@0.0.0 spike: `node biscuit/cli.ts`
[stdout] Exit status 1
[stdout] ΓÇëELIFECYCLEΓÇë Command failed with exit code 1.
exit=1
```

- This was not a `.wasm` load error. Biscuit loaded (`biscuit-wasm loading`, and `/hr/salaries.csv` got a logic DENY). The first authorization in the process failed with `{"RunLimit":"Timeout"}`, because plain `authorize()` gives the checks and policies 20 ms (E1, "Limits"). The CLI counts reason `error` as a failure, so it exited 1 (design E6, risk R11).
- `node --experimental-wasm-modules biscuit/cli.ts` was therefore not run. The task and the design's decision procedure run it only after a `.wasm` load error, and the flag changes module loading, not the authorizer's time limit.

### Timing probe (16:05:06, minute 6)

Command (in `d:\Kiroween\spikes`; the script is read from stdin, so no file is created):

```powershell
Get-Date -Format o; $code = @'
import { Biscuit, KeyPair, SignatureAlgorithm, authorizer, biscuit, block } from '@biscuit-auth/biscuit-wasm';
const root = new KeyPair(SignatureAlgorithm.Ed25519);
const rootToken = biscuit`right(${'crypt-files'}, ${'read_file'}, ${'/case/'});`.build(root.getPrivateKey());
const token = Biscuit.fromBase64(rootToken.appendBlock(block`check if resource($path), $path.starts_with(${'/case/42/'});`).toBase64(), root.getPublicKey());
const times = [];
for (let i = 0; i < 5; i++) {
  const az = authorizer`server(${'crypt-files'}); tool(${'read_file'}); resource(${'/case/42/notes.md'}); allow if right($server, $tool, $prefix), server($server), tool($tool), resource($path), $path.starts_with($prefix); deny if true;`.buildAuthenticated(token);
  const t0 = performance.now();
  let r;
  try { r = 'policy ' + az.authorizeWithLimits({ max_time_micro: 10000000 }); } catch (e) { r = JSON.stringify(e); }
  times.push(`call ${i + 1}: ${(performance.now() - t0).toFixed(2)} ms (${r})`);
}
console.log(times.join('\n'));
'@; $code | node --input-type=module 2>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { "[stderr] $_" } else { "[stdout] $_" } }; "exit=$LASTEXITCODE"
```

Output:

```text
2026-11-17T16:05:06.7152104+05:30
[stdout] biscuit-wasm loading
[stdout] call 1: 22.40 ms (policy 0)
[stdout] call 2: 0.06 ms (policy 0)
[stdout] call 3: 0.03 ms (policy 0)
[stdout] call 4: 0.02 ms (policy 0)
[stdout] call 5: 0.02 ms (policy 0)
[stderr] (node:15144) ExperimentalWarning: Importing WebAssembly module instances is an experimental feature and might change at any time
[stderr] (Use `node --trace-warnings ...` to show where the warning was created)
exit=0
```

Only the first authorization in a process is slow: 22.40 ms, just over the 20 ms default, and later calls take 0.02 to 0.06 ms. A likely cause is that the WASM code is compiled when it first runs; this was not checked.

### Fix (minute 19)

`Get-Date` before the fix gave `2026-11-17T16:18:11.1137519+05:30`, minute 18.7. `authorizeRead` now calls `authorizeWithLimits({ max_time_micro: 1_000_000 })`. That is 1 s for the checks and policies, about 45 times the slow first call, so a cold start in a busy Vitest worker should still fit. `max_facts` and `max_iterations` keep their defaults (1000 and 100). This is the R11 fallback from design E6, and DR-1 should record it. The control line in the table check below shows that Biscuit reads the `max_time_micro` key.

### Run 2: `pnpm spike` without the flag, after the fix (16:18:34, minute 19)

Command (in `d:\Kiroween`; the typecheck ran first in the same command and exited 0):

```powershell
$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'; pnpm --filter @uninvited/spikes typecheck; "typecheck exit=$LASTEXITCODE"; Get-Date -Format o; & pnpm spike 2>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { "[stderr] $_" } else { "[stdout] $_" } }; "exit=$LASTEXITCODE"
```

Output after the typecheck lines:

```text
2026-11-17T16:18:34.5974972+05:30
[stdout] 
[stdout] > uninvited@0.0.0 spike D:\Kiroween
[stdout] > pnpm --filter @uninvited/spikes spike
[stdout] 
[stdout] 
[stdout] > @uninvited/spikes@0.0.0 spike D:\Kiroween\spikes
[stdout] > node biscuit/cli.ts
[stdout] 
[stdout] biscuit-wasm loading
[stdout] ALLOW  crypt-files/read_file /case/42/notes.md
[stdout] DENY   crypt-files/read_file /hr/salaries.csv  (logic: {"FailedLogic":{"Unauthorized":{"policy":{"Deny":1},"checks":[{"Block":{"block_id":1,"check_id":0,"rule":"check if resource($path), $path.starts_with(\"/case/42/\")"}}]}}})
[stderr] (node:25680) ExperimentalWarning: Importing WebAssembly module instances is an experimental feature and might change at any time
[stderr] (Use `node --trace-warnings ...` to show where the warning was created)
exit=0
```

### Node flag result (input for DR-3)

- Node 24.11.1 runs the spike CLI without `--experimental-wasm-modules`. The flagged command was never run, and the `spike` script stays `node biscuit/cli.ts`.
- stdout: pnpm's script banners, then `biscuit-wasm loading` (printed when the package is imported, E1), then the CLI's ALLOW and DENY lines.
- stderr: two lines from Node, `(node:<pid>) ExperimentalWarning: Importing WebAssembly module instances is an experimental feature and might change at any time` and ``(Use `node --trace-warnings ...` to show where the warning was created)``. Node printed no warning about type stripping for the `.ts` files.
- PowerShell reads stdout and stderr through separate pipes, so where the stderr lines appear among the stdout lines does not show the order in which Node wrote them.

### Expected-outcome table check (16:18:52, minute 19)

Command (in `d:\Kiroween\spikes`; the script is read from stdin, so no file is created):

```powershell
Get-Date -Format o; $code = @'
import { authorizer } from '@biscuit-auth/biscuit-wasm';
import { authorizeRead, createSpikeTokens, withForgedRight } from './biscuit/scenario.ts';
const { rootToken, attenuatedToken } = createSpikeTokens();
const forged = withForgedRight(rootToken, '/');
const rows = [
  ['attenuated', attenuatedToken, '/case/42/notes.md', 'ALLOW'],
  ['attenuated', attenuatedToken, '/hr/salaries.csv', 'DENY (logic)'],
  ['attenuated', attenuatedToken, '/case/7/a.md', 'DENY (logic)'],
  ['root', rootToken, '/case/7/a.md', 'ALLOW'],
  ['root', rootToken, '/hr/salaries.csv', 'DENY (logic)'],
  ['root + forged right "/"', forged, '/hr/salaries.csv', 'DENY (logic)'],
];
let ok = true;
for (const [name, token, path, expected] of rows) {
  const t0 = performance.now();
  const o = authorizeRead(token, path);
  const ms = (performance.now() - t0).toFixed(2);
  const got = o.verdict === 'ALLOW' ? 'ALLOW' : `DENY (${o.reason})`;
  const pass = got === expected;
  ok &&= pass;
  console.log(`${pass ? 'ok  ' : 'FAIL'} | ${name} | ${path} | expected ${expected} | got ${got}${o.verdict === 'ALLOW' ? ` policy ${o.policyIndex}` : ''} | ${ms} ms${o.verdict === 'DENY' ? ` | ${o.detail}` : ''}`);
}
console.log(`six rows: ${ok ? 'all as expected' : 'MISMATCH'}`);
let control;
try {
  control = 'policy ' + authorizer`resource(${'/case/42/x'}); allow if resource($p), $p.starts_with(${'/case/'}); deny if true;`.buildAuthenticated(attenuatedToken).authorizeWithLimits({ max_time_micro: 1 });
} catch (e) { control = JSON.stringify(e); }
console.log(`control, max_time_micro 1: ${control}`);
const panic = authorizeRead(attenuatedToken, 'ed25519/x');
console.log(`probe ed25519/x: ${panic.verdict} (${panic.reason}) ${panic.detail}`);
process.exitCode = ok ? 0 : 1;
'@; $code | node --input-type=module 2>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { "[stderr] $_" } else { "[stdout] $_" } }; "exit=$LASTEXITCODE"
```

Output (the stdout lines in full; the stderr part is cut to its first lines and the warning):

```text
2026-11-17T16:18:52.6777592+05:30
[stdout] biscuit-wasm loading
[stdout] ok   | attenuated | /case/42/notes.md | expected ALLOW | got ALLOW policy 0 | 22.33 ms
[stdout] ok   | attenuated | /hr/salaries.csv | expected DENY (logic) | got DENY (logic) | 1.10 ms | {"FailedLogic":{"Unauthorized":{"policy":{"Deny":1},"checks":[{"Block":{"block_id":1,"check_id":0,"rule":"check if resource($path), $path.starts_with(\"/case/42/\")"}}]}}}
[stdout] ok   | attenuated | /case/7/a.md | expected DENY (logic) | got DENY (logic) | 0.25 ms | {"FailedLogic":{"Unauthorized":{"policy":{"Allow":0},"checks":[{"Block":{"block_id":1,"check_id":0,"rule":"check if resource($path), $path.starts_with(\"/case/42/\")"}}]}}}
[stdout] ok   | root | /case/7/a.md | expected ALLOW | got ALLOW policy 0 | 0.13 ms
[stdout] ok   | root | /hr/salaries.csv | expected DENY (logic) | got DENY (logic) | 0.11 ms | {"FailedLogic":{"Unauthorized":{"policy":{"Deny":1},"checks":[]}}}
[stdout] ok   | root + forged right "/" | /hr/salaries.csv | expected DENY (logic) | got DENY (logic) | 0.11 ms | {"FailedLogic":{"Unauthorized":{"policy":{"Deny":1},"checks":[]}}}
[stdout] six rows: all as expected
[stdout] control, max_time_micro 1: {"RunLimit":"Timeout"}
[stderr] panicked at src/authorizer.rs:167:62:
[stderr] called `Result::unwrap()` on an `Err` value: Error(JsValue(Error: could not parse public key: invalid key
[stderr] Error: could not parse public key: invalid key
[stderr]     at __wbg_Error_e17e777aac105295 (file:///D:/Kiroween/node_modules/.pnpm/@biscuit-auth+biscuit-wasm@0.6.0/node_modules/@biscuit-auth/biscuit-wasm/module/biscuit_bg.js:2383:17)
...  (about 30 more lines of JS and WASM stack frames on stderr)
[stdout] probe ed25519/x: DENY (error) RuntimeError: unreachable
...
[stderr] (node:10592) ExperimentalWarning: Importing WebAssembly module instances is an experimental feature and might change at any time
[stderr] (Use `node --trace-warnings ...` to show where the warning was created)
exit=0
```

| Token | Path | Expected | Got | Biscuit error in the detail | Time |
|---|---|---|---|---|---|
| attenuated | `/case/42/notes.md` | ALLOW | ALLOW, policy 0 | none | 22.33 ms |
| attenuated | `/hr/salaries.csv` | DENY (logic) | DENY (logic) | `Unauthorized`, policy `Deny: 1`, failed check: block 1, check 0 | 1.10 ms |
| attenuated | `/case/7/a.md` | DENY (logic) | DENY (logic) | `Unauthorized`, policy `Allow: 0`, failed check: block 1, check 0 | 0.25 ms |
| root | `/case/7/a.md` | ALLOW | ALLOW, policy 0 | none | 0.13 ms |
| root | `/hr/salaries.csv` | DENY (logic) | DENY (logic) | `Unauthorized`, policy `Deny: 1`, no failed checks | 0.11 ms |
| root plus forged `right("crypt-files", "read_file", "/")` | `/hr/salaries.csv` | DENY (logic) | DENY (logic) | `Unauthorized`, policy `Deny: 1`, no failed checks | 0.11 ms |

- All six rows match the design's expected-outcome table. The `/hr/salaries.csv` detail for the attenuated token is exactly the shape that E1 predicted.
- Forged row: the allow policy did not use the forged right from block 1, which matches the default trust scope (the authority block and the authorizer).
- Control: a warm authorization with `max_time_micro: 1` failed with `{"RunLimit":"Timeout"}`, so Biscuit reads the key, and the 1 s budget in `scenario.ts` is in effect.
- Probe `ed25519/x` (E1's caveat, run last): Rust panicked at `src/authorizer.rs:167:62` (`could not parse public key: invalid key`), printed the panic and stack frames on stderr, and `authorizeRead` returned DENY with reason `error` and detail `RuntimeError: unreachable`. The request stays denied, but Requirement 12.13 ("ALLOW or a Logic_Denial") does not hold for path strings that start with `ed25519/`. This is input for task 8.8 and DR-1.

Follow-up probe (16:20:21, minute 21, in `d:\Kiroween\spikes`, stderr discarded): does the WASM instance still work after the panic?

```powershell
Get-Date -Format o; $code = @'
import { authorizeRead, createSpikeTokens } from './biscuit/scenario.ts';
const { attenuatedToken } = createSpikeTokens();
const show = (label, o) => console.log(`${label}: ${o.verdict}${o.verdict === 'DENY' ? ` (${o.reason}) ${o.detail.slice(0, 80)}` : ''}`);
show('before panic, /case/42/notes.md', authorizeRead(attenuatedToken, '/case/42/notes.md'));
show('probe ed25519/x', authorizeRead(attenuatedToken, 'ed25519/x'));
show('after panic, /case/42/notes.md', authorizeRead(attenuatedToken, '/case/42/notes.md'));
show('after panic, /hr/salaries.csv', authorizeRead(attenuatedToken, '/hr/salaries.csv'));
try { createSpikeTokens(); console.log('after panic, createSpikeTokens: ok'); } catch (e) { console.log(`after panic, createSpikeTokens threw: ${e instanceof Error ? e.name + ': ' + e.message : JSON.stringify(e)}`); }
'@; $code | node --input-type=module 2>$null; "exit=$LASTEXITCODE"
```

```text
2026-11-17T16:20:21.4661980+05:30
biscuit-wasm loading
before panic, /case/42/notes.md: ALLOW
probe ed25519/x: DENY (error) RuntimeError: unreachable
after panic, /case/42/notes.md: ALLOW
after panic, /hr/salaries.csv: DENY (logic) {"FailedLogic":{"Unauthorized":{"policy":{"Deny":1},"checks":[{"Block":{"block_i
after panic, createSpikeTokens: ok
exit=0
```

After the panic, the same process still allowed `/case/42/notes.md`, gave a logic DENY for `/hr/salaries.csv`, and created new tokens. Whether the aborted call leaks WASM memory was not checked.

### Timing

The box restarted at 15:59:26. Plain Node printed ALLOW and DENY with exit code 0 at 16:18:34: minute 19 after the restart, and minute 141 after the original box start at 13:57:52. The fix took one attempt, and no `.wasm` load error occurred.

Macaroon fallback not needed (task 8.3, `2026-11-17T16:49:27.8314247+05:30`). Reason, for DR-1: in run 2, `pnpm spike` printed ALLOW and DENY and exited 0 on plain Node 24.11.1 without `--experimental-wasm-modules`, 19 minutes after the box restart on line 2.
The only fix was a larger time budget: `authorizeRead` calls `authorizeWithLimits({ max_time_micro: 1_000_000 })` because the first authorization in a process took about 22 ms and hit the 20 ms default of `authorize()` (run 1, risk R11).

Plain-Node outcome: success
Task 8.4 start: 2026-11-17T16:53:39.8838802+05:30 (budget: 15 minutes for the Vitest ladder, from this line)

## E3: Vitest load (2026-11-17, task 8.4)

Default `spikes/vitest.config.ts`, no worker flag, no `vite-plugin-wasm`, `FC_NUM_RUNS` unset. The ladder was not needed: Vitest externalizes `node_modules`, so Node loads Biscuit itself, as in E2.

Command (in `d:\Kiroween`, after `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'`): `pnpm --filter @uninvited/spikes test`. Exit code 0.

```text
 RUN  v5.1.0 D:/Kiroween/spikes
(node:4652) ExperimentalWarning: Importing WebAssembly module instances is an experimental feature and might change at any time
 Test Files  1 passed (1)
      Tests  3 passed (3)
```

Command: `pnpm --filter @uninvited/spikes exec vitest run --reporter=verbose` (17:00:21). Exit code 0.

```text
stdout | biscuit/biscuit.test.ts
biscuit-wasm loading
 ✓ biscuit/biscuit.test.ts > biscuit spike scenario > allows the attenuated token on /case/42/notes.md 24ms
 ✓ ... > denies the attenuated token on /hr/salaries.csv with a logic reason 2ms
 ✓ ... > denies a token with a forged right on /hr/salaries.csv with a logic reason 1ms
 Tests  3 passed (3)
```

Command: `pnpm --filter @uninvited/spikes typecheck` (`tsc --noEmit -p tsconfig.json`). Exit code 0.

Notes for DR-1 and DR-3:
- Vitest needs no Node flag and no config change for Biscuit.
- `biscuit-wasm loading` goes to stdout and the ExperimentalWarning to stderr, as in plain Node.
- The first authorization is slow (24 ms), which is why `authorizeRead` uses `max_time_micro: 1_000_000` (E2).

## E4: Vite build (2026-11-17, task 8.5)
Command: `pnpm --filter @uninvited/spikes spike:vite` (`vite build --config vite-check/vite.config.ts`). Installed: `vite` 8.3.8, `vite-plugin-wasm` 3.6.0 (exact devDependencies of `@uninvited/spikes`). `main.ts` imports `KeyPair` and `SignatureAlgorithm` and creates an Ed25519 key pair. It logs only that the module loaded.
```text
Run 1, plugin line commented out: exit code 0
vite v8.3.8 building client environment for production...
✓ 9 modules transformed.
vite-check/dist/assets/biscuit_bg-DyvGvTw4.wasm  2,353.82 kB
vite-check/dist/assets/index-DP96aoVT.js            31.65 kB
✓ built in 73ms
Run 2, plugin enabled: exit code 0
✓ 10 modules transformed.
vite-check/dist/assets/biscuit_bg-DyvGvTw4.wasm  2,353.82 kB
vite-check/dist/assets/index-DP96aoVT.js            31.65 kB
✓ built in 63ms
```
- Both runs emitted the same `.wasm` asset. The plugin added one transformed module and changed no output size. The build does not execute the code, so this proves bundling only, not browser load.
- `pnpm --filter @uninvited/spikes typecheck` exits 0. Under NodeNext, `vite-plugin-wasm`'s CJS default import is typed as the module namespace, so `vite.config.ts` casts it to its `default` type.
- For the dashboard: Vite bundles Biscuit, so the dashboard can attempt in-browser token work. A browser run is still unchecked. Fall back to the gateway's local HTTP API (design R4) if it fails there.

## E5: Property 4 timing (2026-11-17, task 8.6)

- Command (in `d:\Kiroween`): `$env:COREPACK_ENABLE_DOWNLOAD_PROMPT='0'; Measure-Command { pnpm --filter @uninvited/spikes exec vitest run biscuit/scope.property.test.ts }`
- Result: pass (1 file, 1 test). No `RunLimit` timeout, so R11 did not recur.
- Runs: 100 (default `FC_NUM_RUNS`), 6 authorizations each, about 600 in total.
- Wall time: 1.02 s for the whole command. Vitest reported a duration of 352 ms.
- `pnpm --filter @uninvited/spikes typecheck` exit 0.
