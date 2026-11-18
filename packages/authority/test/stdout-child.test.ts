import { execSync, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('built package in a child process', () => {
  beforeAll(() => {
    execSync('pnpm exec tsc -p tsconfig.build.json', {
      cwd: pkgDir,
      stdio: 'ignore',
      timeout: 60_000,
      env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' },
    });
  }, 60_000);

  it('createAuthority() writes nothing to stdout and exits 0', () => {
    const url = pathToFileURL(join(pkgDir, 'dist', 'index.js')).href;
    const code = `const m = await import(${JSON.stringify(url)}); await m.createAuthority();`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      cwd: pkgDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    });
    expect(r.stdout).toBe('');
    expect(r.status).toBe(0);
    console.info('child stderr:', r.stderr.slice(0, 300));
  }, 40_000);
});
