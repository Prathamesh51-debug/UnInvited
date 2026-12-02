import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const srcDir = fileURLToPath(new URL('../src/', import.meta.url));
const banned = [
  'node:fs',
  'node:net',
  'node:http',
  'node:https',
  'node:child_process',
  'fetch(',
  'console.log',
  'process.stdout',
];

// echo-http.ts is the one deliberate network server (loopback test upstream), so it may use node:http and node:net.
// filesystem-like.ts reads and writes files under its confined root, so it may use node:fs.
const networkAllowed = new Map([
  ['echo-http.ts', ['node:http', 'node:net']],
  ['filesystem-like.ts', ['node:fs']],
]);

describe('src hygiene', () => {
  it('uses no I/O modules, fetch, or stdout writes', () => {
    const files = readdirSync(srcDir).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const text = readFileSync(join(srcDir, f), 'utf8');
      const allowed = networkAllowed.get(f) ?? [];
      for (const b of banned.filter((x) => !allowed.includes(x))) {
        expect(text.includes(b), `${f} contains ${b}`).toBe(false);
      }
    }
  });
});
