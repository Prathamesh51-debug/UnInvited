import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PROTECTED,
  blockMessage,
  decide,
  extractPath,
  isProtected,
  toResource,
} from '../../../scripts/hooks/guard-write-lib.mjs';
import { PROTECTED_PREFIXES } from '../src/task-scope.js';

const hooksDir = fileURLToPath(new URL('../../../scripts/hooks/', import.meta.url));
const launcherPath = hooksDir + 'guard-write.mjs';
const hookFile = fileURLToPath(new URL('../../../.kiro/hooks/uninvited-write-guard.json', import.meta.url));
const distCli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

const allowCheck = () => ({ code: 0, stdout: 'ALLOW blocks=1\n' });
const ev = (path: unknown, cwd: unknown = '/ws') => ({ tool_name: 'write', tool_input: { path }, cwd });

describe('toResource', () => {
  it('converts a Windows absolute path with a case-insensitive drive', () => {
    expect(toResource('c:\\Work\\Proj\\src\\a.ts', 'C:\\work\\proj', 'win32')).toEqual({
      ok: true,
      resource: '/src/a.ts',
    });
  });

  it('converts a POSIX absolute path and keeps case significant', () => {
    expect(toResource('/ws/src/a.ts', '/ws', 'posix')).toEqual({ ok: true, resource: '/src/a.ts' });
    expect(toResource('/WS/src/a.ts', '/ws', 'posix')).toEqual({ ok: false, reason: 'outside_workspace' });
  });

  it('turns a relative path into a resource and leaves ".." unresolved', () => {
    expect(toResource('src/a.ts', '/ws', 'posix')).toEqual({ ok: true, resource: '/src/a.ts' });
    expect(toResource('/ws/src/../../etc/x', '/ws', 'posix')).toEqual({ ok: true, resource: '/src/../../etc/x' });
  });

  it('rejects paths outside the workspace, including a sibling with the same prefix', () => {
    expect(toResource('/other/a.ts', '/ws', 'posix')).toEqual({ ok: false, reason: 'outside_workspace' });
    expect(toResource('/ws2/a.ts', '/ws', 'posix')).toEqual({ ok: false, reason: 'outside_workspace' });
    expect(toResource('D:\\x\\a.ts', 'C:\\work', 'win32')).toEqual({ ok: false, reason: 'outside_workspace' });
  });
});

describe('extractPath', () => {
  it('reads path, file_path, and filePath, and nothing else', () => {
    expect(extractPath({ path: 'a' })).toBe('a');
    expect(extractPath({ file_path: 'b' })).toBe('b');
    expect(extractPath({ filePath: 'c' })).toBe('c');
    expect(extractPath({ path: 1 })).toBeUndefined();
    expect(extractPath(null)).toBeUndefined();
    expect(extractPath('x')).toBeUndefined();
  });
});

describe('decide', () => {
  it('allows when the check prints ALLOW with exit 0', () => {
    expect(decide(ev('/ws/src/a.ts'), 'tok', allowCheck, 'posix')).toEqual({ allow: true });
  });

  it('passes the workspace-relative resource to the check', () => {
    let seen = '';
    decide(ev('/ws/src/a.ts'), 'tok', (r) => ((seen = r), allowCheck()), 'posix');
    expect(seen).toBe('/src/a.ts');
  });

  it('blocks when there is no string path', () => {
    expect(decide({ tool_input: {}, cwd: '/ws' }, 'tok', allowCheck, 'posix')).toEqual({ allow: false, reason: 'no_path' });
    expect(decide(ev(5), 'tok', allowCheck, 'posix')).toEqual({ allow: false, reason: 'no_path' });
  });

  it('blocks when cwd is missing', () => {
    expect(decide(ev('/ws/a', null), 'tok', allowCheck, 'posix')).toEqual({ allow: false, reason: 'no_cwd' });
  });

  it('blocks a path outside the workspace without running the check', () => {
    let ran = false;
    const d = decide(ev('/etc/passwd'), 'tok', () => ((ran = true), allowCheck()), 'posix');
    expect(d).toEqual({ allow: false, reason: 'outside_workspace' });
    expect(ran).toBe(false);
  });

  it('blocks when there is no token, without running the check', () => {
    let ran = false;
    const d = decide(ev('/ws/a'), undefined, () => ((ran = true), allowCheck()), 'posix');
    expect(d).toEqual({ allow: false, reason: 'no_token' });
    expect(ran).toBe(false);
    expect(decide(ev('/ws/a'), '', allowCheck, 'posix')).toEqual({ allow: false, reason: 'no_token' });
  });

  it('blocks on DENY, on check failure codes, on a throw, and on non-ALLOW output', () => {
    expect(decide(ev('/ws/a'), 'tok', () => ({ code: 1, stdout: 'DENY authority blocks=1\n' }), 'posix')).toEqual({
      allow: false,
      reason: 'denied',
    });
    for (const code of [2, 3]) {
      expect(decide(ev('/ws/a'), 'tok', () => ({ code, stdout: '' }), 'posix')).toEqual({
        allow: false,
        reason: 'check_failed',
      });
    }
    const thrower = () => {
      throw new Error('boom');
    };
    expect(decide(ev('/ws/a'), 'tok', thrower, 'posix')).toEqual({ allow: false, reason: 'check_failed' });
    expect(decide(ev('/ws/a'), 'tok', () => ({ code: 0, stdout: 'hello' }), 'posix')).toEqual({
      allow: false,
      reason: 'check_failed',
    });
  });

  it('never puts the token in the block reason', () => {
    const d = decide(ev('/ws/a'), 'SECRET-TOKEN-VALUE', () => ({ code: 1, stdout: 'DENY' }), 'posix');
    expect(JSON.stringify(d)).not.toContain('SECRET-TOKEN-VALUE');
  });
});

describe('protected paths and task state', () => {
  it('has the same protected list as task-scope.ts', () => {
    expect([...PROTECTED]).toEqual([...PROTECTED_PREFIXES]);
  });

  it('detects protected resources, including disguised forms and letter case', () => {
    for (const r of ['/.git', '/.git/config', '/.KIRO/settings/mcp.json', '/.uninvited/task-token', '/src/../.git/x', '/a\\..\\.git\\x', '/%2egit/x', '/.uninvited%2Ftask-token'])
      expect(isProtected(r), r).toBe(true);
    for (const r of ['/.kiro/specs/a/tasks.md', '/.github/ci.yml', '/src/.git-notes', '/docs/a.md'])
      expect(isProtected(r), r).toBe(false);
  });

  it('blocks a protected path before running the check, whatever the token or state', () => {
    let ran = false;
    const run = () => ((ran = true), allowCheck());
    expect(decide(ev('/ws/.git/config'), 'tok', run, 'posix')).toEqual({ allow: false, reason: 'protected_path' });
    expect(decide(ev('/ws/.uninvited/task-token'), 'tok', run, 'posix', { status: 'active' })).toEqual({
      allow: false,
      reason: 'protected_path',
    });
    expect(ran).toBe(false);
  });

  it('blocks every write when state is empty, unlocated, error, or malformed', () => {
    for (const status of ['empty', 'unlocated', 'error', undefined, 7]) {
      expect(decide(ev('/ws/src/a.ts'), 'tok', allowCheck, 'posix', { status })).toEqual({
        allow: false,
        reason: 'task_scope_empty',
      });
    }
  });

  it('lets active and ended states reach the token check', () => {
    expect(decide(ev('/ws/src/a.ts'), 'tok', allowCheck, 'posix', { status: 'active' })).toEqual({ allow: true });
    expect(decide(ev('/ws/src/a.ts'), 'tok', allowCheck, 'posix', { status: 'ended' })).toEqual({ allow: true });
    expect(decide(ev('/ws/src/a.ts'), undefined, allowCheck, 'posix', { status: 'active' })).toEqual({
      allow: false,
      reason: 'no_token',
    });
  });

  it('puts the widen options and the shell statement in the message, and no token', () => {
    const m = blockMessage('task_scope_empty');
    expect(m).toContain('task-scope');
    expect(m).toContain('_Files:_');
    expect(m).toContain('--workspace-wide');
    expect(m.endsWith('This hook guards the write tool only, not shell.')).toBe(true);
    expect(blockMessage('denied', true)).toContain('--workspace-wide');
    expect(blockMessage('denied', false)).not.toContain('--workspace-wide');
    expect(blockMessage('protected_path').endsWith('not shell.')).toBe(true);
  });
});

describe('hook file', () => {
  const file = JSON.parse(readFileSync(hookFile, 'utf8')) as {
    version: string;
    hooks: Array<{
      name: string;
      trigger: string;
      matcher: string;
      enabled: boolean;
      description: string;
      action: { type: string; command: string };
    }>;
  };
  const hook = file.hooks[0]!;

  it('has the fields Kiro expects and ships disabled', () => {
    expect(file.version).toBe('v1');
    expect(file.hooks).toHaveLength(1);
    expect(hook.trigger).toBe('PreToolUse');
    expect(hook.matcher).toBe('write');
    expect(hook.action).toEqual({ type: 'command', command: 'node scripts/hooks/guard-write.mjs' });
    expect(hook.enabled).toBe(false);
  });

  it('says shell is not guarded', () => {
    expect(hook.description).toMatch(/does not guard shell/i);
  });

  it('has a matcher that does not match shell or execute_bash', () => {
    const re = new RegExp(hook.matcher);
    expect(re.test('shell')).toBe(false);
    expect(re.test('execute_bash')).toBe(false);
    expect(re.test('write')).toBe(true);
  });
});

describe('launcher source', () => {
  const src = readFileSync(launcherPath, 'utf8');
  const lib = readFileSync(hooksDir + 'guard-write-lib.mjs', 'utf8');

  it('spawns without a shell and with stdin ignored', () => {
    expect(src).toContain('shell: false');
    expect(src).toContain("'ignore'");
    expect(src).toContain('process.execPath');
  });

  it('does not use bash', () => {
    expect(src).not.toMatch(/\bbash\b/);
  });

  it('imports only node: built-ins and its own library', () => {
    for (const text of [src, lib]) {
      const specs = [...text.matchAll(/^import\s.*?from\s+'([^']+)'/gm)].map((m) => m[1]!);
      for (const s of specs) expect(s.startsWith('node:') || s === './guard-write-lib.mjs' || s === './hook-stdin.mjs').toBe(true);
    }
  });
});

describe('real launcher run', () => {
  const run = (event: unknown) =>
    spawnSync(process.execPath, [launcherPath], {
      input: JSON.stringify(event),
      encoding: 'utf8',
      timeout: 20_000,
      env: { ...process.env, UNINVITED_WRITE_TOKEN: '' },
    });

  it.skipIf(!existsSync(distCli))('blocks with exit 2 and a write-only message when there is no token', () => {
    const r = run({ tool_name: 'write', tool_input: { path: 'src/a.ts' }, cwd: hooksDir });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('guards the write tool only');
  });

  it.skipIf(!existsSync(distCli))('exits 0 for an MCP tool without a check', () => {
    const r = run({ tool_name: 'mcp_crypt_read_file', tool_input: {}, cwd: hooksDir });
    expect(r.status).toBe(0);
  });

  it.skipIf(!existsSync(distCli))('blocks invalid JSON', () => {
    const r = spawnSync(process.execPath, [launcherPath], { input: 'not json', encoding: 'utf8', timeout: 20_000 });
    expect(r.status).toBe(2);
  });
});
