MCP box start: 2026-11-17T17:03:51.1373976+05:30
MCP box end (task 9.1): 2026-11-17T17:05:09.3360323+05:30
MCP box start (task 9.2): 2026-11-17T17:06:13.7717544+05:30

## E1: SDK versions and decision (2026-11-17, task 9.1)
- `npm view @modelcontextprotocol/server version` -> `2.4.0`; `dist-tags` -> `{ latest: '2.4.0' }`.
- `npm view @modelcontextprotocol/client version` -> `2.4.0`; `dist-tags` -> `{ latest: '2.4.0' }`.
- `npm view @modelcontextprotocol/sdk version` -> `1.32.2`; `dist-tags` -> `{ latest: '1.32.2' }`.
- zod: server and client 2.4.0 depend on `zod` `^4.2.0`; sdk 1.32.2 has peer `zod` `^3.25 || ^4.0`.
- The npm readmes of server and client did not mention in-memory transports.
- Documented in-process connection (SDK repo, main branch):
  - https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/testing.md : `import { InMemoryTransport } from '@modelcontextprotocol/client'` and `InMemoryTransport.createLinkedPair()`.
  - https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/advanced/custom-transports.md, section "Test it against the in-memory pair": calls it the reference implementation.
  - Caveat from testing.md: `createLinkedPair` connects 2025-era instances only. Fine for a local gateway spike.
- Decision: v2 (`@modelcontextprotocol/server` and `/client` 2.4.0). Both are stable 2.x on `latest` with no pre-release suffix, and the docs describe the in-process connection.
- Import specifiers (from the docs; task 9.2 must confirm against the installed typings):
  - Server: `import { McpServer } from '@modelcontextprotocol/server'`
  - Client: `import { Client } from '@modelcontextprotocol/client'`
  - In-memory transport: `import { InMemoryTransport } from '@modelcontextprotocol/client'`
  - Stdio server transport: `import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'` (also exports `serveStdio`)
  - Stdio client transport: `import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'`
  - zod: `import * as z from 'zod/v4'` (dependency range `^4.2.0`)

## E2: greet server and in-process test (2026-11-17, task 9.2)
- Installed (exact): `@modelcontextprotocol/server` 2.4.0, `@modelcontextprotocol/client` 2.4.0, `zod` 4.6.7.
- Verified against installed `.d.mts` typings:
  - `import { McpServer } from '@modelcontextprotocol/server'`
  - `import { Client, InMemoryTransport } from '@modelcontextprotocol/client'` (InMemoryTransport is exported by the client package, in `dist/index.d.mts`)
  - `import * as z from 'zod/v4'`
  - `registerTool` takes `inputSchema: z.object({...})` (a zod object, as in the typings' own example).
  - Stdio server transport: `@modelcontextprotocol/server/stdio` (from E1, not exercised here).
- Files: `spikes/mcp/greet-server.ts` (`createGreetServer()`, one tool `greet`), `spikes/mcp/greet.test.ts`.
- `InMemoryTransport.createLinkedPair()` connected the server and client. `listTools` returned only `greet`. `callTool` with `{ name: 'Ada' }` returned `[{ type: 'text', text: 'Hello, Ada!' }]`.
- Results, all exit 0:
  - `pnpm --filter @uninvited/spikes exec vitest run mcp/greet.test.ts`: 1 passed.
  - `pnpm --filter @uninvited/spikes test`: 3 files, 5 tests passed (Biscuit tests included).
  - `pnpm --filter @uninvited/spikes typecheck`: no errors.
- Problems with v2: none. Stayed on v2, well inside the deadline (the run took about 2 minutes).