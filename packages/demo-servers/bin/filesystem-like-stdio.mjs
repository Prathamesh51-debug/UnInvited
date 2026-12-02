#!/usr/bin/env node
// Usage: node packages/demo-servers/bin/filesystem-like-stdio.mjs <allowed-directory>
// Stdout is the JSON-RPC stream; diagnostics go to stderr.
try {
  await import('../dist/filesystem-like-stdio.js');
} catch (e) {
  if (e && e.code === 'ERR_MODULE_NOT_FOUND') {
    process.stderr.write('not built. Run: pnpm --filter @uninvited/demo-servers build\n');
    process.exit(2);
  }
  throw e;
}
