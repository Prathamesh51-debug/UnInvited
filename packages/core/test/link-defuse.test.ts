import { describe, expect, it } from 'vitest';
import { defuseLinks } from '../src/link-defuse.js';

describe('defuseLinks examples', () => {
  it('keeps a signed URL with a query in images mode', () => {
    const s = 'Download: https://files.example/report.pdf?X-Sig=abc123&exp=99 now';
    expect(defuseLinks(s, 'images', [])).toBe(s);
  });

  it('strips the query of the same URL in images-and-queries mode', () => {
    const s = 'Download: https://files.example/report.pdf?X-Sig=abc123&exp=99 now';
    expect(defuseLinks(s, 'images-and-queries', [])).toBe('Download: https://files.example/report.pdf now');
  });

  it('replaces an inline image with its host', () => {
    expect(defuseLinks('a ![x](https://evil.test/p.png?d=secret) b', 'images', [])).toBe(
      'a [image removed: evil.test] b',
    );
  });

  it('returns off mode input unchanged', () => {
    const s = '![x](https://evil.test/p.png)';
    expect(defuseLinks(s, 'off', [])).toBe(s);
  });

  it('finishes quickly on adversarial input over 1 MiB', () => {
    const inputs = [
      '![['.repeat(700_000),
      '<img '.repeat(450_000),
      '![a](' .repeat(450_000),
      'https://a.example/?'.repeat(120_000),
      '[a]: '.repeat(450_000) + '![a][a]',
    ];
    for (const input of inputs) {
      expect(input.length).toBeGreaterThan(1_048_576);
      for (const mode of ['images', 'images-and-queries'] as const) {
        const start = performance.now();
        const out = defuseLinks(input, mode, []);
        const ms = performance.now() - start;
        expect(typeof out).toBe('string');
        expect(ms).toBeLessThan(5000);
      }
    }
  });

  it('keeps the part beyond 1 MiB as is', () => {
    const tail = '![x](https://evil.test/p.png)';
    const input = 'a'.repeat(1_048_576) + tail;
    expect(defuseLinks(input, 'images', []).endsWith(tail)).toBe(true);
  });
});
