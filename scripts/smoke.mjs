// Usage: node scripts/smoke.mjs <http(s) url>
// Exit 0 when every check passes, 1 when any fails, 2 on bad usage.
// When /api/hosted/status reports hosted mode, it also runs the hosted flow (create a workspace, add the
// demo server, approve, map, invite, one allowed and one denied call). Output is PASS/FAIL lines only;
// the workspace key and invitation are never printed. The workspace is not deleted by the script: the
// server's idle sweep removes it after WORKSPACE_IDLE_TTL_MS.
import { runSmoke } from './smoke-lib.mjs';

const url = process.argv[2];
let valid = false;
if (url !== undefined && process.argv.length === 3) {
  try {
    const u = new URL(url);
    valid = u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    valid = false;
  }
}
if (!valid) {
  process.stderr.write('usage: node scripts/smoke.mjs <http(s)://host[:port]>\n');
  process.exit(2);
}

const results = await runSmoke(url);
for (const r of results) {
  process.stdout.write(r.ok ? `PASS ${r.name}\n` : `FAIL ${r.name}: ${r.detail}\n`);
}
// Set the code and let Node drain open sockets; process.exit() with live fetch
// connections crashes Node on Windows (exit 0xC0000409).
process.exitCode = results.every((r) => r.ok) ? 0 : 1;
