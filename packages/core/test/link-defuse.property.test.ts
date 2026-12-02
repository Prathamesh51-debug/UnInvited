import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { defuseLinks, type LinkMode } from '../src/link-defuse.js';

const modes = fc.constantFrom<LinkMode>('off', 'images', 'images-and-queries');
const activeModes = fc.constantFrom<LinkMode>('images', 'images-and-queries');
const hostNames = ['a.example', 'b.example', 'cdn.test', 'evil.test'];
const hosts = fc.constantFrom(...hostNames);
const allowLists = fc.subarray(hostNames);
const word = fc.stringMatching(/^[a-z ]{0,12}$/);
const segment = fc.stringMatching(/^[a-z0-9]{1,8}$/);

// Small inputs built from risky fragments, so Property 15 stays far below the 1 MiB limit.
const fragments = [
  '![', '](', ')', '[', ']', ']: ', '<img ', 'src="', '"', '>', 'https://', 'http://', 'a.example',
  'evil.test', '/p.png', '?', '#', 'q=1', ' ', '\n', '!', '\\', '<', '(', "'", 'x', '[image removed]',
  '[image removed: a.example]',
];
const riskyText = fc
  .array(fc.constantFrom(...fragments), { maxLength: 40 })
  .map((parts) => parts.join(''));

type ImageKind = 'inline' | 'reference' | 'html';

function buildImage(kind: ImageKind, url: string): { image: string; trailer: string } {
  if (kind === 'inline') return { image: `![alt](${url})`, trailer: '' };
  if (kind === 'html') return { image: `<img src="${url}" alt="x">`, trailer: '' };
  return { image: '![alt][r1]', trailer: `\n\n[r1]: ${url}\n` };
}

describe('defuseLinks properties', () => {
  // Feature: response-guards, Property 15: Link defuser is idempotent
  it('Property 15: Link defuser is idempotent', () => {
    fc.assert(
      fc.property(riskyText, modes, allowLists, (s, mode, allow) => {
        const once = defuseLinks(s, mode, allow);
        expect(defuseLinks(once, mode, allow)).toBe(once);
      }),
    );
  });

  // Feature: response-guards, Property 16: Images are removed unless the host is allowed
  it('Property 16: Images are removed unless the host is allowed', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<ImageKind>('inline', 'reference', 'html'),
        hosts,
        segment,
        allowLists,
        activeModes,
        word,
        word,
        (kind, host, path, allow, mode, before, after) => {
          const url = `https://${host}/${path}.png`;
          const { image, trailer } = buildImage(kind, url);
          const input = `${before}${image}${after}${trailer}`;
          const out = defuseLinks(input, mode, allow);
          if (allow.includes(host)) {
            expect(out).toBe(input);
          } else {
            // The reference definition line is removed; the blank line before it stays.
            const left = kind === 'reference' ? '\n\n' : '';
            expect(out).toBe(`${before}[image removed: ${host}]${after}${left}`);
            expect(out).not.toContain(url);
          }
        },
      ),
    );
  });

  // Feature: response-guards, Property 17: Text without URLs or images is unchanged
  it('Property 17: Text without URLs or images is unchanged, and off changes nothing', () => {
    const plain = fc
      .string({ maxLength: 200 })
      .filter((s) => !/http|!\[|<img/i.test(s));
    fc.assert(
      fc.property(plain, modes, allowLists, (s, mode, allow) => {
        expect(defuseLinks(s, mode, allow)).toBe(s);
      }),
    );
    fc.assert(
      fc.property(riskyText, allowLists, (s, allow) => {
        expect(defuseLinks(s, 'off', allow)).toBe(s);
      }),
    );
  });

  // Feature: response-guards, Property 18: Query stripping
  it('Property 18: Query stripping', () => {
    fc.assert(
      fc.property(
        hosts,
        segment,
        segment,
        segment,
        fc.constantFrom('?', '#', '?x=1#'),
        allowLists,
        word,
        (host, path, key, value, sep, allow, before) => {
          const base = `https://${host}/${path}`;
          const url = `${base}${sep}${key}=${value}`;
          const input = `${before}see ${url} end`;
          expect(defuseLinks(input, 'images', allow)).toBe(input);
          const out = defuseLinks(input, 'images-and-queries', allow);
          expect(out).toBe(allow.includes(host) ? input : `${before}see ${base} end`);
        },
      ),
    );
  });
});
