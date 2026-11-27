import { describe, expect, it } from 'vitest';
import {
  BASELINE_PREFIXES,
  PROTECTED_PREFIXES,
  deriveTaskScope,
  extractTaskBlock,
} from '../src/task-scope.js';

const J = '/docs/kiro-journal/';

function task(lines: string[]): string {
  return ['# Plan', '', '- [ ] 1. Group', ...lines.map((l) => `  ${l}`), '', '- [ ] 2. Other', '  - [ ] 2.1 Next `other/dir/`'].join(
    '\n',
  );
}

describe('extractTaskBlock', () => {
  it('stops at the next checkbox of the same or lower indent', () => {
    const text = task(['- [-] 1.1 First `a/b.ts`', '  - detail `a/c/`', '- [ ] 1.2 Second `z/y.ts`']);
    const block = extractTaskBlock(text, '1.1');
    expect(block).toContain('a/b.ts');
    expect(block).toContain('a/c/');
    expect(block).not.toContain('z/y.ts');
  });

  it('does not confuse 1.1 with 1.10 and returns undefined for unknown ids', () => {
    const text = '- [ ] 1.10 Ten `x/y.ts`\n- [ ] 1.1 One `a/b.ts`';
    expect(extractTaskBlock(text, '1.1')).toContain('a/b.ts');
    expect(extractTaskBlock(text, '9.9')).toBeUndefined();
  });
});

describe('deriveTaskScope', () => {
  it('widens files to their directory and adds the baseline', () => {
    const s = deriveTaskScope(task(['- [ ] 1.1 Edit `packages/gateway/src/task-scope.ts`']), '1.1');
    expect(s).toMatchObject({ source: 'task', truncated: false });
    expect(s.prefixes).toEqual([J, '/packages/gateway/src/'].sort());
  });

  it('reads _Files:_ items, backticked or bare, and drops covered prefixes', () => {
    const s = deriveTaskScope(
      task(['- [ ] 1.1 Work', '  _Files:_ `apps/x/a.ts`, apps\\y\\b.ts, apps/x/deep/c.ts, ./lib/']),
      '1.1',
    );
    expect(s.prefixes).toEqual(['/apps/x/', '/apps/y/', J, '/lib/']);
  });

  it('falls back to spec-level _Packages:_ lines', () => {
    const text = ['_Packages:_ `packages/core`', '', '- [ ] 1.1 No paths here, run `pnpm test`'].join('\n');
    const s = deriveTaskScope(text, '1.1');
    expect(s.source).toBe('packages');
    expect(s.prefixes).toEqual([J, '/packages/core/']);
  });

  it('ignores _Packages:_ lines inside a task block', () => {
    const text = ['- [ ] 1.1 Nothing', '  _Packages:_ packages/core'].join('\n');
    expect(deriveTaskScope(text, '1.1').prefixes).toEqual([]);
  });

  it('adds no baseline to an empty scope', () => {
    const s = deriveTaskScope('- [ ] 1.1 Just words', '1.1');
    expect(s).toEqual({ prefixes: [], source: 'none', rejected: [], truncated: false });
    expect(deriveTaskScope('- [ ] 1.1 x', '2.2').prefixes).toEqual([]);
  });

  it('rejects a file in the workspace root', () => {
    const s = deriveTaskScope('- [ ] 1.1 Edit `package.json`', '1.1');
    expect(s.prefixes).toEqual([]);
    expect(s.rejected).toEqual([{ text: 'package.json', reason: 'root_file' }]);
  });

  it('rejects protected paths in any letter case and ancestors of them', () => {
    const s = deriveTaskScope(
      '- [ ] 1.1 `.KIRO/Settings/mcp.json` `.git/hooks/` `.uninvited/task-token` `.kiro/` `.kiro/settings.json`',
      '1.1',
    );
    expect(s.prefixes).toEqual([]);
    expect(s.rejected.map((r) => r.reason).sort()).toEqual([
      'covers_protected',
      'covers_protected',
      'protected',
      'protected',
      'protected',
    ]);
  });

  it('allows .kiro siblings outside settings', () => {
    expect(deriveTaskScope('- [ ] 1.1 `.kiro/specs/x/tasks.md`', '1.1').prefixes).toEqual([
      '/.kiro/specs/x/',
      J,
    ]);
  });

  it.each([
    ['../x/a.ts', 'invalid_path'],
    ['a/../b/c.ts', 'invalid_path'],
    ['a/./b/c.ts', 'invalid_path'],
    ['a//b/c.ts', 'invalid_path'],
    ['a/%2F/b.ts', 'invalid_path'],
    ['a/%252e%252e/b.ts', 'invalid_path'],
    ['a/%5C/b.ts', 'invalid_path'],
    ['a/.../b.ts', 'invalid_path'],
    ['a\u0000b/c.ts', 'invalid_path'],
    ['a/b:c/d.ts', 'invalid_path'],
    ['/etc/passwd.txt', 'not_relative'],
    ['C:\\Windows\\x.ini', 'not_relative'],
    ['C:/Windows/x.ini', 'not_relative'],
    [`${'a/'.repeat(600)}f.ts`, 'invalid_path'],
  ])('rejects hostile candidate %j', (cand, reason) => {
    const s = deriveTaskScope(`- [ ] 1.1 Work\n  _Files:_ ${cand}`, '1.1');
    expect(s.prefixes).toEqual([]);
    expect(s.rejected.map((r) => r.reason)).toEqual([reason]);
  });

  it('skips words, flags, scopes, and URLs that are not paths', () => {
    const s = deriveTaskScope(
      '- [ ] 1.1 Run `pnpm test` and `deriveTaskScope` via `@uninvited/core` or `https://x.dev/a/b` or `--flag/x`',
      '1.1',
    );
    expect(s.prefixes).toEqual([]);
    expect(s.rejected.every((r) => r.reason === 'not_a_path')).toBe(true);
  });

  it('accepts a trailing glob as a directory', () => {
    expect(deriveTaskScope('- [ ] 1.1 `src/gen/**`', '1.1').prefixes).toEqual([J, '/src/gen/']);
  });

  it('caps at 32 prefixes, keeps the baseline, and flags truncation', () => {
    const files = Array.from({ length: 40 }, (_, i) => `d${String(i).padStart(2, '0')}/f.ts`).join(', ');
    const s = deriveTaskScope(`- [ ] 1.1 Work\n  _Files:_ ${files}`, '1.1');
    expect(s.prefixes).toHaveLength(32);
    expect(s.truncated).toBe(true);
    expect(s.prefixes).toContain(J);
  });

  it('is deterministic and keeps constants consistent', () => {
    const text = task(['- [ ] 1.1 `a/b.ts`']);
    expect(deriveTaskScope(text, '1.1')).toEqual(deriveTaskScope(text, '1.1'));
    expect(BASELINE_PREFIXES).toEqual([J]);
    expect(PROTECTED_PREFIXES).toEqual(['/.kiro/settings/', '/.git/', '/.uninvited/']);
  });
});
