import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const srcDir = fileURLToPath(new URL('../src/', import.meta.url));

// Stdout of `uninvited serve` carries only JSON-RPC (DR-3). cli.ts gets its output through injected callbacks.
const forbidden: { name: string; pattern: RegExp }[] = [
  { name: 'console.log', pattern: /console\s*\.\s*log\b/ },
  { name: 'console.info', pattern: /console\s*\.\s*info\b/ },
  { name: 'console.debug', pattern: /console\s*\.\s*debug\b/ },
  { name: 'process.stdout', pattern: /process\s*\.\s*stdout\b/ },
  { name: 'static Biscuit import', pattern: /^\s*(?:import|export)\b[^;]*?\bfrom\s*['"]@biscuit-auth\/biscuit-wasm['"]/m },
  { name: 'bare Biscuit import', pattern: /^\s*import\s*['"]@biscuit-auth\/biscuit-wasm['"]/m },
];

describe('gateway src hygiene', () => {
  const files = readdirSync(srcDir).filter((f) => f.endsWith('.ts'));

  it('scans the source files', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const { name, pattern } of forbidden) {
    it(`has no ${name}`, () => {
      for (const f of files) {
        const text = readFileSync(join(srcDir, f), 'utf8');
        expect(pattern.test(text), `${f} contains ${name}`).toBe(false);
      }
    });
  }
});
