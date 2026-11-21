// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Builds the dashboard through the Vite API into a temp directory and checks the
// output against the server's strict CSP (no inline code, no inline styles, no
// external origins). Requirements 8.7, 10.1, 10.2, 10.3.

const EXTERNAL_URL = /url\(\s*['"]?\s*(?:https?:|\/\/)/i;
const EXTERNAL_IMPORT = /@import\s+(?:url\(\s*)?['"]?\s*(?:https?:|\/\/)/i;
const EXTERNAL_ESM_IMPORT = /\b(?:from|import)\s*\(?\s*['"`](?:https?:|\/\/)/i;

let outDir = '';
let html = '';
let css: Array<{ name: string; text: string }> = [];
let js: Array<{ name: string; text: string }> = [];

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full) : [full];
  });
}

function isSameOrigin(url: string): boolean {
  const value = url.trim();
  if (value.startsWith('//')) return false;
  // A scheme (`http:`, `data:`, `javascript:` ...) before any `/`, `?`, or `#` makes it absolute.
  return !/^[a-z][a-z0-9+.-]*:/i.test(value);
}

beforeAll(async () => {
  outDir = mkdtempSync(join(tmpdir(), 'uninvited-dist-build-'));
  await build({
    root: process.cwd(),
    logLevel: 'silent',
    build: { outDir, emptyOutDir: true },
  });
  const files = listFiles(outDir);
  html = readFileSync(join(outDir, 'index.html'), 'utf8');
  const read = (f: string) => ({ name: f, text: readFileSync(f, 'utf8') });
  css = files.filter((f) => f.endsWith('.css')).map(read);
  js = files.filter((f) => f.endsWith('.js')).map(read);
}, 60_000);

afterAll(() => {
  if (outDir !== '' && resolve(outDir).startsWith(resolve(tmpdir()))) {
    rmSync(outDir, { recursive: true, force: true });
  }
});

describe('dashboard build through the Vite API (CSP)', () => {
  it('emits index.html with scripts only by src, no <style> element, no style attribute', () => {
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

  it('uses only relative or same-origin src and href in index.html', () => {
    const urls = [...html.matchAll(/\s(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)].map(
      (m) => m[1] ?? m[2] ?? m[3] ?? '',
    );
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) expect(isSameOrigin(url), url).toBe(true);
  });

  it('emits CSS with no style attribute, @font-face, @import, or external url()', () => {
    expect(css.length).toBeGreaterThan(0);
    for (const { name, text } of css) {
      expect(text, name).not.toMatch(/\sstyle\s*=/i);
      expect(text, name).not.toMatch(/@font-face/i);
      expect(text, name).not.toMatch(/@import/i);
      expect(text, name).not.toMatch(EXTERNAL_URL);
      for (const m of text.matchAll(/url\(\s*['"]?([^'")\s]*)/gi)) {
        expect(isSameOrigin(m[1] ?? ''), `${name}: ${m[0]}`).toBe(true);
      }
    }
  });

  it('emits JS with no external url(), @import, or module import', () => {
    expect(js.length).toBeGreaterThan(0);
    for (const { name, text } of js) {
      expect(text, name).not.toMatch(EXTERNAL_URL);
      expect(text, name).not.toMatch(EXTERNAL_IMPORT);
      expect(text, name).not.toMatch(EXTERNAL_ESM_IMPORT);
    }
  });
});
