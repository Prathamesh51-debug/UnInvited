import assert from 'node:assert/strict';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function verify() {
  const { runCli } = await import('../packages/gateway/dist/cli.js');
  const keyDir = await mkdtemp(join(tmpdir(), 'uninvited-session-demo-'));
  const run = async (args) => {
    let stdout = '';
    const code = await runCli(args, {
      stdout: (value) => { stdout += value; },
      stderr: () => {},
    }, { keyDir });
    return { code, stdout };
  };

  try {
    const session = 'terminal-demo';
    const issued = await run(['invite', '--tools', 'crypt__read_file', '--prefix', '/case/42/', '--expires', '5m', '--session', session]);
    assert.equal(issued.code, 0);
    const invitation = issued.stdout.trim();
    assert.ok(invitation.length > 0);
    const check = ['check', invitation, 'crypt__read_file', '/case/42/notes.md'];
    const withoutSession = await run(check);
    assert.equal(withoutSession.code, 1);
    assert.ok(withoutSession.stdout.startsWith('DENY '));
    console.log('Access Denied — no session was provided.');

    const withSession = await run([...check, '--session', session]);
    assert.equal(withSession.code, 0);
    assert.ok(withSession.stdout.startsWith('ALLOW '));
    console.log('Access Approved — the signed invitation matches this session.');
  } finally {
    await Promise.all(['root.key', 'root.pub'].map(name => rm(join(keyDir, name), { force: true })));
    await rmdir(keyDir);
  }
}

try {
  await verify();
} catch (error) {
  console.error(error?.code === 'ERR_MODULE_NOT_FOUND'
    ? 'Build the gateway first with pnpm --filter @uninvited/gateway build.'
    : 'Session verification failed. Check the Node version, gateway build, and temporary directory access.');
  process.exitCode = 1;
}
