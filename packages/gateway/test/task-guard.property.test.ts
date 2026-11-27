import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuthority, loadOrCreateRootKey, normalizeResource } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import { decide, isProtected, toResource } from '../../../scripts/hooks/guard-write-lib.mjs';
import { PROTECTED_PREFIXES, deriveTaskScope } from '../src/task-scope.js';

let authority: Authority;
let keyDir: string;
let rootKey: Awaited<ReturnType<typeof loadOrCreateRootKey>>;

beforeAll(async () => {
  authority = await createAuthority();
  keyDir = await mkdtemp(path.join(tmpdir(), 'uninvited-task-guard-'));
  rootKey = await loadOrCreateRootKey(authority.biscuit, keyDir);
});
afterAll(async () => {
  await rm(keyDir, { recursive: true, force: true });
});

const HOSTILE = [
  '..', '.', '', '%2F', '%2f', '%5C', '%5c', '%252F', '%2e%2e', '%2E%2E', '\\', '\0', '\u0001', '. ', ' .', '...',
  'a b', 'C:', '*', '~',
];
const PROTECTED_NAMES = ['.kiro', 'settings', '.git', '.uninvited', '.KIRO', 'Settings', '.Git', '.UNINVITED'];
const SAFE = fc.stringMatching(/^[A-Za-z0-9_-]{1,8}(\.[A-Za-z0-9]{1,4})?$/);
const segment = fc.oneof(
  { weight: 4, arbitrary: SAFE },
  { weight: 3, arbitrary: fc.constantFrom(...HOSTILE) },
  { weight: 3, arbitrary: fc.constantFrom(...PROTECTED_NAMES) },
);
const separator = fc.constantFrom('/', '/', '\\');
const leading = fc.constantFrom('', '', './', '/', '\\', 'C:\\', '../', '%2F');
const pathText = fc
  .tuple(leading, fc.array(segment, { minLength: 1, maxLength: 4 }), separator, fc.constantFrom('', '/', '/**'))
  .map(([lead, segs, sep, tail]) => `${lead}${segs.join(sep)}${tail}`);

const taskText = fc
  .tuple(fc.array(pathText, { minLength: 1, maxLength: 8 }), fc.boolean())
  .map(([paths, ticks]) =>
    [
      '- [ ] 1. Group',
      '  - [ ] 1.1 Do it',
      ticks ? `    - Edit ${paths.map((p) => `\`${p}\``).join(' and ')}` : `    - _Files: ${paths.join(', ')}_`,
      '- [ ] 2. Other',
    ].join('\n'),
  );

const WORKSPACES = [
  { platform: 'posix' as const, cwd: '/ws', sep: '/' },
  { platform: 'win32' as const, cwd: 'C:\\ws', sep: '\\' },
];

function caseVariant(s: string, mode: number): string {
  return mode === 0 ? s : mode === 1 ? s.toUpperCase() : s.replace(/[a-z]/g, (c, i: number) => (i % 2 ? c.toUpperCase() : c));
}

// Raw write path: built from a derived prefix (or arbitrary), with hostile and protected segments.
function writePath(prefixes: string[]): fc.Arbitrary<{ raw: string; ws: (typeof WORKSPACES)[number] }> {
  const base = prefixes.length > 0 ? fc.constantFrom(...prefixes, '/') : fc.constant('/');
  return fc
    .tuple(
      fc.constantFrom(...WORKSPACES),
      base,
      fc.array(fc.oneof(SAFE, fc.constantFrom(...HOSTILE), fc.constantFrom(...PROTECTED_NAMES)), { maxLength: 5 }),
      fc.constantFrom('abs', 'rel', 'abs-backslash'),
      fc.integer({ min: 0, max: 2 }),
      fc.integer({ min: 0, max: 3 }),
    )
    .map(([ws, prefix, segs, kind, mode, climb]) => {
      const rel = prefix.slice(1) + [...Array<string>(climb === 3 ? 1 : 0).fill('..'), ...segs].join('/');
      const body = caseVariant(rel, mode);
      if (kind === 'rel') return { raw: body, ws };
      const sep = kind === 'abs-backslash' ? '\\' : ws.sep;
      const joined = body.split('/').join(sep);
      const root = ws.cwd;
      return { raw: `${root}${root.endsWith(sep) ? '' : sep}${joined}`, ws };
    });
}

describe('task guard containment', () => {
  // Feature: kiro-task-invitations, Property 2: Every allowed write lies under a derived prefix
  // **Validates: Requirements 7.1, 7.2, 2.2**
  it('Property 2: Every allowed write lies under a derived prefix', () => {
    let allowed = 0;
    let blocked = 0;
    fc.assert(
      fc.property(
        taskText.chain((text) => {
          const prefixes = deriveTaskScope(text, '1.1').prefixes;
          return fc.tuple(fc.constant(prefixes), fc.array(writePath(prefixes), { minLength: 1, maxLength: 12 }));
        }),
        ([prefixes, writes]) => {
          if (prefixes.length === 0) return;
          const token = authority.invite(rootKey.privateKey, {
            tools: ['kiro__write'],
            resourcePrefixes: prefixes,
            expiresAt: new Date(Date.now() + 3_600_000),
          });
          const runCheck = (resource: string) => {
            const r = authority.authorize(token, { server: 'kiro', tool: 'write', resource, now: new Date() });
            return { code: r.verdict === 'ALLOW' ? 0 : 1, stdout: r.verdict === 'ALLOW' ? 'ALLOW blocks=1\n' : 'DENY\n' };
          };
          for (const { raw, ws } of writes) {
            const d = decide(
              { tool_name: 'write', tool_input: { path: raw }, cwd: ws.cwd },
              'tok',
              runCheck,
              ws.platform,
              { status: 'active' },
            );
            if (!d.allow) {
              blocked++;
              continue;
            }
            allowed++;
            const res = toResource(raw, ws.cwd, ws.platform);
            expect(res.ok).toBe(true);
            if (!res.ok) continue;
            const norm = normalizeResource(res.resource);
            expect(norm.ok).toBe(true);
            if (!norm.ok) continue;
            expect(prefixes.some((p) => norm.path.startsWith(p) && res.resource.startsWith(p))).toBe(true);
            expect(isProtected(res.resource)).toBe(false);
            expect(isProtected(norm.path)).toBe(false);
            const lower = norm.path.toLowerCase();
            for (const p of PROTECTED_PREFIXES) {
              expect(lower.startsWith(p) || lower === p.slice(0, -1)).toBe(false);
            }
          }
        },
      ),
    );
    // the generator must reach both outcomes, or the property is vacuous
    expect(allowed).toBeGreaterThan(0);
    expect(blocked).toBeGreaterThan(0);
  });
});
