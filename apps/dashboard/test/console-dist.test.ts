// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Checks the built console (packages/gateway/console-ui) against default-src 'self'.
// Skipped when the console has not been built (`pnpm --filter @uninvited/dashboard build:console`).
// Requirements 12.1, 12.2, 12.4.

const outDir = fileURLToPath(new URL('../../../packages/gateway/console-ui', import.meta.url));
const built = existsSync(join(outDir, 'console.html'));

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    return e.isDirectory() ? listFiles(full) : [full];
  });
}

function isSameOrigin(url: string): boolean {
  const v = url.trim();
  if (v.startsWith('//')) return false;
  return !/^[a-z][a-z0-9+.-]*:/i.test(v);
}

describe.skipIf(!built)('built console (CSP)', () => {
  const html = built ? readFileSync(join(outDir, 'console.html'), 'utf8') : '';
  const files = built ? listFiles(outDir) : [];
  const read = (ext: string) =>
    files.filter((f) => f.endsWith(ext)).map((f) => ({ name: f, text: readFileSync(f, 'utf8') }));

  it('has scripts only by src, no <style>, no style attribute, no inline handlers', () => {
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    expect(scripts.length).toBeGreaterThan(0);
    for (const s of scripts) {
      expect(s[2]?.trim()).toBe('');
      expect(s[1]).toMatch(/\bsrc\s*=/i);
    }
    expect(html).not.toMatch(/<style\b/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
  });

  it('uses only same-origin src and href', () => {
    const urls = [...html.matchAll(/\s(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)].map(
      (m) => m[1] ?? m[2] ?? m[3] ?? '',
    );
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) expect(isSameOrigin(url), url).toBe(true);
  });

  it('emits CSS with no style attribute, @import, or external url()', () => {
    const css = read('.css');
    expect(css.length).toBeGreaterThan(0);
    for (const { name, text } of css) {
      expect(text, name).not.toMatch(/\sstyle\s*=/i);
      expect(text, name).not.toMatch(/@import/i);
      for (const m of text.matchAll(/url\(\s*['"]?([^'")\s]*)/gi)) {
        expect(isSameOrigin(m[1] ?? ''), `${name}: ${m[0]}`).toBe(true);
      }
    }
  });

  it('emits JS with no external import or url()', () => {
    const js = read('.js');
    expect(js.length).toBeGreaterThan(0);
    for (const { name, text } of js) {
      expect(text, name).not.toMatch(/url\(\s*['"]?\s*(?:https?:|\/\/)/i);
      expect(text, name).not.toMatch(/\b(?:from|import)\s*\(?\s*['"`](?:https?:|\/\/)/i);
    }
  });
});
