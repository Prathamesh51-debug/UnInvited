import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const typesFile = fileURLToPath(new URL('../../src/console/types.ts', import.meta.url));
const backendFile = fileURLToPath(new URL('../../src/console/backend.ts', import.meta.url));
const uiDir = fileURLToPath(new URL('../../../../apps/dashboard/src/console/', import.meta.url));

function importSpecifiers(text: string): string[] {
  return [...text.matchAll(/(?:import|export)\s[^;]*?from\s+['"]([^'"]+)['"]|import\s+['"]([^'"]+)['"]/g)].map(
    (m) => (m[1] ?? m[2]) as string,
  );
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(f) ? [p] : [];
  });
}

describe('console types hygiene', () => {
  it('types.ts imports nothing', () => {
    expect(importSpecifiers(readFileSync(typesFile, 'utf8'))).toEqual([]);
  });

  it('backend.ts imports only ./types.js', () => {
    expect(importSpecifiers(readFileSync(backendFile, 'utf8'))).toEqual(['./types.js', './types.js']);
  });

  it('console UI imports only console-types from the gateway', () => {
    if (!existsSync(uiDir)) return;
    for (const f of walk(uiDir)) {
      for (const s of importSpecifiers(readFileSync(f, 'utf8'))) {
        if (s.startsWith('@uninvited/gateway')) expect(s, f).toBe('@uninvited/gateway/console-types');
        expect(s.startsWith('node:'), f).toBe(false);
      }
    }
  });
});
