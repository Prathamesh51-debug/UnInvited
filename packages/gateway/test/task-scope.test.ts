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

  it('caps at 16 prefixes, keeps the baseline, and flags truncation', () => {
    const files = Array.from({ length: 40 }, (_, i) => `d${String(i).padStart(2, '0')}/f.ts`).join(', ');
    const s = deriveTaskScope(`- [ ] 1.1 Work\n  _Files:_ ${files}`, '1.1');
    expect(s.prefixes).toHaveLength(16);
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

// Excerpts copied from .kiro/specs/gateway-pinning/tasks.md (tasks 1.1, 2.1, 2.2), so the deriver is
// exercised on the text style Kiro actually runs against.
const REAL_TASKS = [
  '## Tasks',
  '- [x] 1. Scaffolding',
  '  - [x] 1.1 Create the shared test setup package and wire the configs (no install)',
  '    - `packages/test-setup`: `package.json` (`@uninvited/test-setup`, private, `type: module`, catalog devDeps `fast-check`, `typescript`, `vitest`, `@types/node`; `test` and `typecheck` scripts), `tsconfig.json`, `vitest.config.ts` (`passWithNoTests: true`). Move `packages/core/test/setup/fast-check.ts` to `src/fast-check.ts` and `packages/core/test/num-runs.test.ts` to `test/num-runs.test.ts` (fix its import).',
  '    - Point `setupFiles` in `packages/core/vitest.config.ts` at `../test-setup/src/fast-check.ts` and in `spikes/vitest.config.ts` at `../packages/test-setup/src/fast-check.ts`. Delete both old copies (`packages/core/test/setup/`, `spikes/test/setup/`). Rewrite the "Shared setup" and "fast-check" setup-file lines in `.kiro/steering/testing.md`.',
  '    - _Requirements: 10.8_',
  '- [x] 2. Pure gateway modules',
  '  - [x] 2.1 Config loader and name mapping',
  '    - `packages/gateway/src/config.ts` (zod schema, `parseConfig`, `loadConfig`, `ConfigError`, path resolution against the config directory, defaults) and `src/names.ts` (`prefixName`, `splitName`).',
  '    - `test/config.test.ts`: a valid config; each rejection (unknown key, duplicate alias). Defaults and path resolution.',
  '    - `test/names.property.test.ts`: `Property 4` (aliases from the alias regex, tool names that may contain `__`).',
  '    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/config.test.ts test/names.property.test.ts`',
  '    - **Property 4: Prefixed names split back**',
  '  - [x] 2.2 Lockfile read, write, and stable serialization',
  '    - `src/lockfile.ts`: types, zod `parseLock`, `serializeLock`, `readLock`, `LockError`.',
  '    - Proof: `pnpm --filter @uninvited/gateway exec vitest run test/lockfile.test.ts test/lockfile.property.test.ts`',
].join('\n');

describe('deriveTaskScope on real tasks.md text', () => {
  it('derives a scope from a block with commands, scoped packages, and root files', () => {
    const s = deriveTaskScope(REAL_TASKS, '2.1');
    expect(s.source).toBe('task');
    expect(s.prefixes).toEqual([J, '/packages/gateway/src/', '/src/', '/test/']);
    // The Proof command is a candidate (it contains a slash) but is not a path.
    expect(s.rejected.map((r) => r.reason)).toEqual(['not_a_path']);
  });

  it('does not read a neighbouring task block', () => {
    const s = deriveTaskScope(REAL_TASKS, '2.2');
    expect(s.prefixes).toEqual([J, '/src/']);
    expect(s.prefixes).not.toContain('/packages/gateway/src/');
  });

  it('keeps allowed paths and reports root files, parent traversal, and package names by reason', () => {
    const s = deriveTaskScope(REAL_TASKS, '1.1');
    expect(s.prefixes).toEqual([
      '/.kiro/steering/',
      J,
      '/packages/core/',
      '/packages/test-setup/',
      '/spikes/',
      '/src/',
      '/test/',
    ]);
    const reasonOf = (text: string) => s.rejected.find((r) => r.text === text)?.reason;
    expect(reasonOf('package.json')).toBe('root_file');
    expect(reasonOf('tsconfig.json')).toBe('root_file');
    expect(reasonOf('../test-setup/src/fast-check.ts')).toBe('invalid_path');
    expect(reasonOf('@uninvited/test-setup')).toBe('not_a_path');
    expect(s.truncated).toBe(false);
  });
});

describe('_Packages:_ fallback', () => {
  it('takes several comma-separated and backticked package paths when the block names none', () => {
    const text = [
      '_Packages:_ packages/core, `packages/gateway`, apps/dashboard',
      '',
      '- [ ] 1.1 Run `pnpm test` and check results',
    ].join('\n');
    const s = deriveTaskScope(text, '1.1');
    expect(s.source).toBe('packages');
    expect(s.prefixes).toEqual(['/apps/dashboard/', J, '/packages/core/', '/packages/gateway/']);
  });

  it('falls back when every path in the block is rejected, and keeps those rejections', () => {
    const text = ['_Packages:_ packages/core', '- [ ] 1.1 Edit `package.json` and `../x/y.ts`'].join('\n');
    const s = deriveTaskScope(text, '1.1');
    expect(s.source).toBe('packages');
    expect(s.prefixes).toEqual([J, '/packages/core/']);
    expect(s.rejected.map((r) => r.reason).sort()).toEqual(['invalid_path', 'root_file']);
  });

  it('does not use the fallback when the block yields a prefix', () => {
    const text = ['_Packages:_ packages/core', '- [ ] 1.1 Edit `lib/a.ts`'].join('\n');
    const s = deriveTaskScope(text, '1.1');
    expect(s.source).toBe('task');
    expect(s.prefixes).toEqual(['/lib/', J].sort());
  });

  it('ignores _Packages:_ lines that sit inside another task block', () => {
    const text = ['- [ ] 1.1 Other', '  _Packages:_ packages/core', '- [ ] 1.2 Words only'].join('\n');
    expect(deriveTaskScope(text, '1.2')).toMatchObject({ prefixes: [], source: 'none' });
  });
});

describe('protected path rejection reasons', () => {
  it.each([
    ['.kiro/settings/mcp.json', 'protected'],
    ['.kiro/settings/', 'protected'],
    ['.git/hooks/pre-commit.sample', 'protected'],
    ['.uninvited/task-token', 'protected'],
    ['.UNINVITED/usage/', 'protected'],
    ['.kiro/', 'covers_protected'],
  ])('reports %j as %s', (cand, reason) => {
    const s = deriveTaskScope(`- [ ] 1.1 Work\n  _Files:_ ${cand}`, '1.1');
    expect(s.rejected).toEqual([{ text: cand, reason }]);
    expect(s.prefixes).toEqual([]);
  });

  it('keeps allowed paths next to a protected one and still adds the baseline', () => {
    const s = deriveTaskScope('- [ ] 1.1 `.git/config` `src/a.ts`', '1.1');
    expect(s.prefixes).toEqual([J, '/src/']);
    expect(s.rejected).toEqual([{ text: '.git/config', reason: 'protected' }]);
  });
});

describe('scope cap', () => {
  const files = (n: number) =>
    Array.from({ length: n }, (_, i) => `d${String(i).padStart(2, '0')}/f.ts`).join(', ');

  it('keeps 16 prefixes without truncation, baseline included', () => {
    const s = deriveTaskScope(`- [ ] 1.1 Work\n  _Files:_ ${files(15)}`, '1.1');
    expect(s.prefixes).toHaveLength(16);
    expect(s.truncated).toBe(false);
  });

  it('drops the last sorted prefix first when one over the cap', () => {
    const s = deriveTaskScope(`- [ ] 1.1 Work\n  _Files:_ ${files(16)}`, '1.1');
    expect(s.prefixes).toHaveLength(16);
    expect(s.truncated).toBe(true);
    expect(s.prefixes).toContain(J);
    expect(s.prefixes).not.toContain('/d15/');
    expect(s.prefixes).toContain('/d14/');
  });
});

describe('empty scope fails closed', () => {
  it('returns no prefixes and no baseline when only protected paths are named', () => {
    const s = deriveTaskScope('- [ ] 1.1 Edit `.git/config` and `.uninvited/task-state.json`', '1.1');
    expect(s.prefixes).toEqual([]);
    expect(s.source).toBe('none');
    expect(s.truncated).toBe(false);
    expect(s.rejected.map((r) => r.reason)).toEqual(['protected', 'protected']);
  });

  it('returns an empty scope when the _Packages:_ fallback is also all rejected', () => {
    const text = ['_Packages:_ .kiro/settings, .git', '- [ ] 1.1 Edit `package.json`'].join('\n');
    const s = deriveTaskScope(text, '1.1');
    expect(s.prefixes).toEqual([]);
    expect(s.source).toBe('none');
    expect(s.rejected.map((r) => r.reason)).toContain('root_file');
    expect(s.rejected.map((r) => r.reason)).toContain('protected');
  });

  it('returns an empty scope for a blank task id or an empty text', () => {
    expect(deriveTaskScope('- [ ] 1.1 `a/b.ts`', '  ').prefixes).toEqual([]);
    expect(deriveTaskScope('', '1.1')).toEqual({ prefixes: [], source: 'none', rejected: [], truncated: false });
  });
});
