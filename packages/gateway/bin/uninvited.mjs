#!/usr/bin/env node
let runCli;
try {
  ({ runCli } = await import('../dist/cli.js'));
} catch (e) {
  if (e && e.code === 'ERR_MODULE_NOT_FOUND') {
    process.stderr.write('uninvited is not built. Run: pnpm --filter @uninvited/gateway build\n');
    process.exit(2);
  }
  throw e;
}
process.exitCode = await runCli(process.argv.slice(2), {
  stdout: (s) => process.stdout.write(s),
  stderr: (s) => process.stderr.write(s),
});
