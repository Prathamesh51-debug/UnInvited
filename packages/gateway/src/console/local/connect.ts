// The exact mcp.json entries to paste for Kiro. Tokens appear only as the placeholder
// `<invitation>`. This module never writes any file, least of all under .kiro/settings/.
import { mcpEntry } from '../../init.js';
import type { ConnectEntries, McpEntry } from '../types.js';

export const INVITATION_PLACEHOLDER = '<invitation>';
export const DEFAULT_GATEWAY_MCP_URL = 'http://127.0.0.1:3000/mcp';
const ENTRY_NAME = 'uninvited';

export interface ConnectOptions {
  /** Absolute path of bin/uninvited.mjs. */
  binPath: string;
  /** Absolute path of the gateway config. */
  configPath: string;
  /** URL of a running `serve --http` gateway's /mcp. */
  httpUrl?: string;
}

export function connectEntries(o: ConnectOptions): ConnectEntries {
  const full = JSON.parse(mcpEntry({ binPath: o.binPath, configPath: o.configPath })) as {
    mcpServers: Record<string, unknown>;
  };
  const stdio: McpEntry = { name: ENTRY_NAME, json: JSON.stringify(full.mcpServers[ENTRY_NAME], null, 2) };
  const http: McpEntry = {
    name: ENTRY_NAME,
    json: JSON.stringify(
      { url: o.httpUrl ?? DEFAULT_GATEWAY_MCP_URL, headers: { Authorization: `Bearer ${INVITATION_PLACEHOLDER}` } },
      null,
      2,
    ),
  };
  return { stdio, http };
}
