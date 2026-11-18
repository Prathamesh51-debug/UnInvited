import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const srcDir = fileURLToPath(new URL('../src/', import.meta.url));
const PKG = '@biscuit-auth/biscuit-wasm';

const files = readdirSync(srcDir, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.ts'))
  .map((f) => ({ name: f.split(path.sep).join('/'), text: readFileSync(path.join(srcDir, f), 'utf8') }));

describe('authority src hygiene', () => {
  it('has no runtime static import of the Biscuit package', () => {
    const staticImport = new RegExp(
      `^\\s*(?:import|export)\\s+(?!type\\b)[^;]*?from\\s+['"]${PKG}['"]|^\\s*import\\s+['"]${PKG}['"]`,
      'm',
    );
    expect(files.filter((f) => staticImport.test(f.text)).map((f) => f.name)).toEqual([]);
  });

  it('dynamic-imports the Biscuit package only in biscuit-loader.ts', () => {
    const dynamicImport = new RegExp(`import\\(\\s*['"]${PKG}['"]\\s*\\)`);
    expect(files.filter((f) => dynamicImport.test(f.text)).map((f) => f.name)).toEqual(['biscuit-loader.ts']);
  });
});
