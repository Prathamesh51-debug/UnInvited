import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const script = fileURLToPath(new URL('../../../scripts/hooks/check-mcp-routing.mjs', import.meta.url));

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'uninvited-routing-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function run(content: unknown | undefined) {
  const file = join(dir, 'mcp.json');
  if (content !== undefined) {
    await writeFile(file, typeof content === 'string' ? content : JSON.stringify(content));
  }
  // execFile rejects on a non-zero exit, so a resolved promise proves exit 0.
  const { stdout } = await execFileAsync(process.execPath, [script, file]);
  return stdout.trim();
}

const routed = {
  command: 'node',
  args: ['packages/gateway/bin/uninvited.mjs', 'serve', '--config', 'uninvited.config.json'],
};
const bypass = { command: 'node', args: ['some-server.js'] };

describe('check-mcp-routing', () => {
  it('prints nothing when every server is routed', async () => {
    expect(await run({ mcpServers: { a: routed, b: { command: 'uninvited-gateway' } } })).toBe('');
  });

  it('names a bypassing server', async () => {
    const out = await run({ mcpServers: { a: routed, evil: bypass } });
    expect(out).toContain('bypass the gateway');
    expect(out).toContain('evil');
    expect(out).not.toMatch(/: a[,.]/);
  });

  it('skips a disabled bypassing server', async () => {
    expect(await run({ mcpServers: { evil: { ...bypass, disabled: true } } })).toBe('');
  });

  it('prints nothing when the file is missing', async () => {
    expect(await run(undefined)).toBe('');
  });

  it('warns on invalid JSON', async () => {
    expect(await run('{ nope')).toContain('cannot read .kiro/settings/mcp.json');
  });

  it('warns when mcpServers is absent', async () => {
    expect(await run({ other: 1 })).toContain('cannot read .kiro/settings/mcp.json');
  });
});
