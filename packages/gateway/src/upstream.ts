import path from 'node:path';
import type { Client, Transport } from '@modelcontextprotocol/client';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { serverIdentity } from '@uninvited/core';
import type { ToolDefinition } from '@uninvited/core';
import type { HttpServerConfig, StdioServerConfig } from './config.js';
import type { ReasonCode } from './decision.js';
import { hashServerFiles } from './hash-files.js';

export type UpstreamServer = StdioServerConfig | HttpServerConfig;
export type UpstreamConnector = (server: UpstreamServer, baseDir: string) => Promise<Transport>;

export const MAX_TOOL_PAGES = 10;
export const MAX_TOOLS = 500;

/** stdio: StdioClientTransport (stderr inherited, never the gateway's stdout). http: rejects. */
export const defaultConnector: UpstreamConnector = async (server, baseDir) => {
  if (server.transport !== 'stdio') throw new Error('transport_unsupported');
  return new StdioClientTransport({
    command: server.command,
    args: server.args,
    // A provided env replaces the default one (on Windows that drops PATH), so merge over it.
    env: { ...getDefaultEnvironment(), ...server.env },
    cwd: server.cwd !== undefined ? path.resolve(baseDir, server.cwd) : path.resolve(baseDir),
    stderr: 'inherit',
  });
};

export type IdentityOutcome =
  | { ok: true; id: string; caveats: readonly string[] }
  | { ok: false; reason: ReasonCode; detail: string };

function identityError(detail: string): IdentityOutcome {
  return { ok: false, reason: 'identity_error', detail };
}

export async function resolveIdentity(server: UpstreamServer, baseDir: string): Promise<IdentityOutcome> {
  if (server.transport !== 'stdio') return identityError('transport_unsupported');
  let result;
  if (server.identityDir !== undefined) {
    let files;
    try {
      files = await hashServerFiles(path.resolve(baseDir, server.identityDir));
    } catch (e) {
      return identityError(e instanceof Error ? e.message : 'cannot hash server files');
    }
    result = serverIdentity({ kind: 'local', command: server.command, args: server.args, files });
  } else {
    result = serverIdentity({ kind: 'npx', command: server.command, args: server.args });
  }
  return result.ok ? { ok: true, id: result.id, caveats: result.caveats } : identityError(result.reason);
}

/** Follows nextCursor, at most 10 pages and 500 tools; exceeding either limit throws. */
export async function listAllTools(client: Client): Promise<ToolDefinition[]> {
  const tools: ToolDefinition[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_TOOL_PAGES; page++) {
    const res = await client.listTools(cursor === undefined ? undefined : { cursor });
    for (const t of res.tools) tools.push(t as unknown as ToolDefinition);
    if (tools.length > MAX_TOOLS) throw new Error(`upstream lists more than ${MAX_TOOLS} tools`);
    if (res.nextCursor === undefined || res.nextCursor === null || res.nextCursor === '') return tools;
    cursor = res.nextCursor;
  }
  throw new Error(`upstream lists more than ${MAX_TOOL_PAGES} pages of tools`);
}
