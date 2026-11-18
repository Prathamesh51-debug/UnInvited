// Kiro SessionStart hook: warns about MCP servers that bypass the UnInvited gateway.
// Node built-ins only. Prints a warning or nothing. Always exits 0.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const target = process.argv[2] ?? path.join(repoRoot, '.kiro', 'settings', 'mcp.json');

const GATEWAY_COMMANDS = new Set(['uninvited', 'uninvited.cmd', 'uninvited-gateway']);

function baseName(value) {
  return path.basename(String(value).replace(/\\/g, '/'));
}

function isRouted(server) {
  const command = typeof server.command === 'string' ? baseName(server.command) : '';
  if (GATEWAY_COMMANDS.has(command)) return true;
  const args = Array.isArray(server.args) ? server.args : [];
  return args.some(
    (arg, i) =>
      typeof arg === 'string' && baseName(arg) === 'uninvited.mjs' && args[i + 1] === 'serve',
  );
}

function unreadable(reason) {
  console.log(
    `UnInvited warning: cannot read .kiro/settings/mcp.json (${reason}); MCP routing not checked.`,
  );
}

try {
  let text;
  try {
    text = readFileSync(target, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') text = undefined;
    else throw error;
  }
  if (text !== undefined) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      parsed = undefined;
      unreadable(`invalid JSON: ${error.message}`);
    }
    if (parsed !== undefined) {
      const servers = parsed === null ? undefined : parsed.mcpServers;
      if (typeof servers !== 'object' || servers === null || Array.isArray(servers)) {
        unreadable('no mcpServers object');
      } else {
        const bypassing = Object.entries(servers)
          .filter(([, s]) => s !== null && typeof s === 'object' && s.disabled !== true)
          .filter(([, s]) => !isRouted(s))
          .map(([name]) => name);
        if (bypassing.length > 0) {
          console.log(
            `UnInvited warning: these MCP servers bypass the gateway and get no pinning: ${bypassing.join(', ')}. Route them through uninvited.config.json (see README).`,
          );
        }
      }
    }
  }
} catch (error) {
  try {
    unreadable(error instanceof Error ? error.message : 'unexpected error');
  } catch {
    // ignore
  }
}
process.exitCode = 0;
