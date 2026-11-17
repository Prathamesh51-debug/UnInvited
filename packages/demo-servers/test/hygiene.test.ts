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

describe('src hygiene', () => {
  it('uses no I/O modules, fetch, or stdout writes', () => {
    const files = readdirSync(srcDir).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const text = readFileSync(join(srcDir, f), 'utf8');
      for (const b of banned) {
        expect(text.includes(b), `${f} contains ${b}`).toBe(false);
      }
    }
  });
});
