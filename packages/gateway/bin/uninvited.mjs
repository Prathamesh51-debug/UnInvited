#!/usr/bin/env node
const args = process.argv.slice(2);
const notBuilt = (e) => {
  if (e && e.code === 'ERR_MODULE_NOT_FOUND') {
    process.stderr.write('uninvited is not built. Run: pnpm --filter @uninvited/gateway build\n');
    process.exit(2);
  }
  throw e;
};

if (args[0] === 'serve') {
  let runServe;
  try {
    ({ runServe } = await import('../dist/serve.js'));
  } catch (e) {
    notBuilt(e);
  }
  // Stdout is the JSON-RPC stream here: only diagnostics on stderr.
  process.exitCode = await runServe(args.slice(1), { stdout: (s) => process.stdout.write(s) });
} else if (args[0] === 'ui') {
  let runUi;
  try {
    ({ runUi } = await import('../dist/console/cli-ui.js'));
  } catch (e) {
    notBuilt(e);
  }
  // One stdout line (the one-time URL); diagnostics and the access log go to stderr.
  process.exitCode = await runUi(args.slice(1), { stdout: (s) => process.stdout.write(s) });
} else {
  let runCli;
  try {
    ({ runCli } = await import('../dist/cli.js'));
  } catch (e) {
    notBuilt(e);
  }
  process.exitCode = await runCli(args, {
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
  });
}
