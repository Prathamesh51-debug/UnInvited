import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Vitest runs with the package directory as cwd (import.meta.url is not a file URL under happy-dom).
const indexPath = resolve(process.cwd(), 'dist', 'index.html');

describe('built index.html', () => {
  it.skipIf(!existsSync(indexPath))('has no inline script body and no style attribute', () => {
    const html = readFileSync(indexPath, 'utf8');
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    expect(scripts.length).toBeGreaterThan(0);
    for (const s of scripts) {
      expect(s[2]?.trim()).toBe('');
      expect(s[1]).toMatch(/\bsrc=/);
    }
    expect(html).not.toMatch(/\sstyle\s*=/i);
  });
});
