import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { normalizePrefix } from '@uninvited/authority';
import { PROTECTED_PREFIXES, deriveTaskScope } from '../src/task-scope.js';

const HOSTILE = [
  '..', '.', '', '%2F', '%2f', '%5C', '%5c', '%252F', '%2e%2e', '%2E%2E', '\\', '\0', '\u0001', '. ', ' .',
  '...', 'a b', 'C:', 'c:', '*', '**', '~',
];
const PROTECTED_NAMES = ['.kiro', 'settings', '.git', '.uninvited', '.KIRO', 'Settings', '.Git', '.UNINVITED'];
const SAFE = fc.stringMatching(/^[A-Za-z0-9_-]{1,12}(\.[A-Za-z0-9]{1,4})?$/);

const segment = fc.oneof(
  { weight: 4, arbitrary: SAFE },
  { weight: 3, arbitrary: fc.constantFrom(...HOSTILE) },
  { weight: 3, arbitrary: fc.constantFrom(...PROTECTED_NAMES) },
  { weight: 1, arbitrary: fc.string({ maxLength: 6 }) },
);
const separator = fc.constantFrom('/', '/', '\\', '//', '/./');
const leading = fc.constantFrom('', '', './', '/', '\\', 'C:\\', 'c:/', 'D:', '../', '..\\', '%2F', '/ws/', '~/');

const pathText = fc
  .tuple(leading, fc.array(segment, { minLength: 1, maxLength: 6 }), separator, fc.constantFrom('', '/', '\\', '/**', '/*'))
  .map(([lead, segs, sep, tail]) => `${lead}${segs.join(sep)}${tail}`);

const line = (paths: string[]): fc.Arbitrary<string> =>
  fc.constantFrom('backtick', 'files', 'filesTicks').map((kind) => {
    if (kind === 'backtick') return `    - Edit ${paths.map((p) => `\`${p}\``).join(' and ')}`;
    if (kind === 'files') return `    - _Files: ${paths.join(', ')}_`;
    return `    - _Files: ${paths.map((p) => `\`${p}\``).join(', ')}_`;
  });

const taskText = fc
  .tuple(
    fc.array(pathText, { minLength: 0, maxLength: 60 }),
    fc.array(pathText, { minLength: 0, maxLength: 4 }),
    fc.constantFrom('\n', '\r\n'),
  )
  .chain(([paths, pkgs, eol]) =>
    fc.array(fc.integer({ min: 1, max: 4 }), { minLength: 1, maxLength: 20 }).chain((sizes) => {
      const chunks: string[][] = [];
      let at = 0;
      for (const n of sizes) {
        if (at >= paths.length) break;
        chunks.push(paths.slice(at, at + n));
        at += n;
      }
      if (at < paths.length) chunks.push(paths.slice(at));
      return fc.tuple(...chunks.map((c) => line(c))).map((lines) =>
        [
          '# Plan',
          ...pkgs.map((p) => `_Packages: \`${p}\`_`),
          '- [ ] 1. Group',
          '  - [ ] 1.1 Do it',
          ...lines,
          '- [ ] 2. Other',
          eol === '\n' ? '' : '',
        ].join(eol),
      );
    }),
  );

function related(prefix: string): boolean {
  const lower = prefix.toLowerCase();
  return PROTECTED_PREFIXES.some((p) => lower.startsWith(p) || p.startsWith(lower));
}

describe('task scope bounds', () => {
  // Feature: kiro-task-invitations, Property 1: Derived scope stays inside the workspace and outside protected directories
  it('Property 1: Derived scope stays inside the workspace and outside protected directories', () => {
    let nonEmpty = 0;
    let rejectedSome = 0;
    fc.assert(
      fc.property(taskText, fc.constantFrom('1.1', '1'), (text, id) => {
        const scope = deriveTaskScope(text, id);
        if (scope.prefixes.length > 0) nonEmpty++;
        if (scope.rejected.length > 0) rejectedSome++;
        expect(scope.prefixes.length).toBeLessThanOrEqual(16);
        for (const p of scope.prefixes) {
          expect(p.startsWith('/') && p.endsWith('/')).toBe(true);
          expect(p).not.toBe('/');
          expect(normalizePrefix(p).ok).toBe(true);
          // inside the workspace root: no traversal, backslash, drive, encoded separator, or control character
          expect(p.split('/').some((s) => s === '..' || s === '.')).toBe(false);
          expect(p).not.toMatch(/[\\%:]|[\u0000-\u001f\u007f]|\/\//);
          expect(related(p)).toBe(false);
        }
      }),
    );
    // the generator must exercise both accepted and rejected paths, or the property is vacuous
    expect(nonEmpty).toBeGreaterThan(0);
    expect(rejectedSome).toBeGreaterThan(0);
  });
});

const words = fc.array(fc.stringMatching(/^[a-z]{1,8}$/), { minLength: 1, maxLength: 6 }).map((w) => w.join(' '));

describe('task scope determinism', () => {
  // Feature: kiro-task-invitations, Property 5: Scope derivation is deterministic
  it(
    'Property 5: Scope derivation is deterministic',
    () => {
      fc.assert(
        fc.property(
          taskText,
          fc.constantFrom('1.1', '1', '2', '9.9'),
          words,
          words,
          (text, id, before, after) => {
            const first = deriveTaskScope(text, id);
            // repeated calls: deep equal, same order
            expect(deriveTaskScope(text, id)).toEqual(first);
            // CRLF vs LF
            const lf = text.replace(/\r\n/g, '\n');
            const crlf = lf.replace(/\n/g, '\r\n');
            expect(deriveTaskScope(lf, id)).toEqual(deriveTaskScope(crlf, id));
            // surrounding unrelated tasks that name no path
            const wrapped = [
              `- [ ] 7. Unrelated before`,
              `  - ${before}`,
              '',
              text,
              '',
              `- [ ] 8. Unrelated after`,
              `  - ${after}`,
            ].join('\n');
            expect(deriveTaskScope(wrapped, id)).toEqual(first);
          },
        ),
      );
    },
    60_000,
  );
});
