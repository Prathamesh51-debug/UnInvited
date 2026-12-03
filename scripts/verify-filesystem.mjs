import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../packages/gateway/package.json', import.meta.url));
const { Client } = require('@modelcontextprotocol/client');
const { StdioClientTransport } = require('@modelcontextprotocol/client/stdio');
const temp = await realpath(tmpdir());
const work = await mkdtemp(join(temp, 'uninvited-filesystem-demo-'));
const bin = join(repo, 'packages/gateway/bin/uninvited.mjs');
const config = join(work, 'config.json');
const keyDir = join(work, 'keys');
const data = join(work, 'files');
const session = 'support-demo';
const tool = 'fs__read_file';

function runCli(args) {
  return execFileSync(process.execPath, [bin, ...args], {
    cwd: work, encoding: 'utf8', windowsHide: true, timeout: 15000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

try {
  await mkdir(join(data, 'support'), { recursive: true });
  await mkdir(join(data, 'payroll'));
  await writeFile(join(data, 'support/ticket.md'), 'VPN access needs a new device approval.\n');
  await writeFile(join(data, 'payroll/sample.txt'), 'Synthetic restricted contents.\n');
  await writeFile(config, JSON.stringify({
    version: 1,
    authority: 'required',
    lockfile: 'uninvited.lock',
    auditLog: 'audit.jsonl',
    resources: { fs: { read_file: { arg: 'path' } } },
    servers: [{
      alias: 'fs',
      transport: 'stdio',
      command: 'node',
      args: [join(repo, 'packages/demo-servers/bin/filesystem-like-stdio.mjs'), data],
      identityDir: join(repo, 'packages/demo-servers/dist'),
    }],
  }));

  runCli(['approve', 'fs', '--config', config]);
  const token = runCli(['invite', '--tools', tool, '--prefix', '/support/', '--expires', '5m',
    '--session', session, '--key-dir', keyDir]);
  const client = new Client({ name: 'uninvited-filesystem-demo', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bin, 'serve', '--config', config, '--key-dir', keyDir],
    cwd: work,
    env: { PATH: process.env.PATH ?? '', UNINVITED_TOKEN: token, UNINVITED_SESSION: session },
    stderr: 'ignore',
  });
  try {
    await client.connect(transport);
    const allowed = await client.callTool({ name: tool, arguments: { path: '/support/ticket.md' } });
    assert.notEqual(allowed.isError, true);
    assert.match(JSON.stringify(allowed.content), /VPN access needs a new device approval/);
    console.log('Access Approved | /support/ticket.md');
    console.log('  VPN access needs a new device approval.');

    const denied = await client.callTool({ name: tool, arguments: { path: '/payroll/sample.txt' } });
    assert.equal(denied.isError, true);
    assert.doesNotMatch(JSON.stringify(denied), /Synthetic restricted contents/);
    const audit = await readFile(join(work, 'audit.jsonl'), 'utf8');
    assert.match(audit, /authority_denied/);
    console.log('Access Denied   | /payroll/sample.txt');
    console.log('  Gateway audit: authority_denied');
  } finally {
    await client.close();
  }
} catch {
  console.error('Filesystem demo failed. Check the gateway and demo-server builds and temporary directory access.');
  process.exitCode = 1;
} finally {
  const actual = await realpath(work);
  if (dirname(actual) === temp && basename(actual).startsWith('uninvited-filesystem-demo-')) {
    await rm(actual, { recursive: true, force: true, maxRetries: 3 });
  }
}

