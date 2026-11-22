// Usage: node scripts/smoke.mjs <http(s) url>
// Exit 0 when every check passes, 1 when any fails, 2 on bad usage.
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
