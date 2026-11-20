import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { formatLog } from '../src/log.js';

describe('hygiene', () => {
  it('no source file names the Biscuit package', () => {
    const dir = fileURLToPath(new URL('../src/', import.meta.url));
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) expect(readFileSync(join(dir, f), 'utf8'), f).not.toContain('biscuit-wasm');
  });

  it('log lines hold at most 6 characters of a sandbox ID', () => {
    const id = 'AbCdEfGhIjKlMnOpQrStUv';
    const line = formatLog({ method: 'POST', route: '/api/sandbox/:id/reset', status: 204, ms: 1.4, sandbox: id });
    expect(line).not.toContain(id);
    expect(line).not.toContain(id.slice(0, 7));
    expect(JSON.parse(line)).toEqual({ method: 'POST', route: '/api/sandbox/:id/reset', status: 204, ms: 1, sandbox: 'AbCdEf' });
  });
});
