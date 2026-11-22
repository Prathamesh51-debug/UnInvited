import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuthority, loadOrCreateRootKey, normalizeResource } from '@uninvited/authority';
import type { Authority, Invitation } from '@uninvited/authority';
import { decide, toResource } from '../../../scripts/hooks/guard-write-lib.mjs';

const CWD = '/ws';
const BASE_TOOLS = ['kiro__write', 'kiro__read'] as const;
const PREFIXES = ['/src/', '/src/app/', '/docs/', '/srcx/'] as const;

let authority: Authority;
let keyDir: string;
let rootKey: Awaited<ReturnType<typeof loadOrCreateRootKey>>;

beforeAll(async () => {
  authority = await createAuthority();
  keyDir = await mkdtemp(path.join(tmpdir(), 'uninvited-guard-'));
  rootKey = await loadOrCreateRootKey(authority.biscuit, keyDir);
});
afterAll(async () => {
  await rm(keyDir, { recursive: true, force: true });
});

const hostile = ['..', '.', '', '%2F', '%2f', '%5C', '%252F', '%2e%2e', '\\', '\0', '\n', '. ', ' .', '...'];
const segment = fc.oneof(
  fc.constantFrom('src', 'app', 'docs', 'srcx', 'a.ts', 'x'),
  fc.constantFrom(...hostile),
);
const rawPath = fc
  .tuple(fc.constantFrom('rel', 'abs'), fc.array(segment, { minLength: 1, maxLength: 6 }))
  .map(([kind, segs]) => (kind === 'abs' ? `${CWD}/${segs.join('/')}` : segs.join('/')));

type Step = { kind: 'tools'; v: string[] } | { kind: 'prefix'; v: string[] };
const step: fc.Arbitrary<Step> = fc.oneof(
  fc.subarray([...BASE_TOOLS], { minLength: 1 }).map((v) => ({ kind: 'tools' as const, v })),
  fc.subarray([...PREFIXES], { minLength: 1 }).map((v) => ({ kind: 'prefix' as const, v })),
);
const chain = fc.array(step, { maxLength: 3 });

function build(steps: Step[], basePrefixes: readonly string[]): Invitation {
  let token = authority.invite(rootKey.privateKey, {
    tools: BASE_TOOLS,
    resourcePrefixes: basePrefixes,
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  for (const s of steps) {
    token = authority.narrow(token, s.kind === 'tools' ? { tools: s.v } : { resourcePrefixes: s.v });
  }
  return token;
}

const event = (p: string) => ({ tool_name: 'write', tool_input: { path: p }, cwd: CWD });
const authorizeWith = (token: Invitation) => (resource: string) => {
  const r = authority.authorize(token, { server: 'kiro', tool: 'write', resource, now: new Date() });
  return { code: r.verdict === 'ALLOW' ? 0 : 1, stdout: r.verdict === 'ALLOW' ? `ALLOW blocks=${r.blocks}\n` : 'DENY\n' };
};

describe('write guard properties', () => {
  // Feature: kiro-integration, Property 1: Hook decision equals authority decision
  // **Validates: Requirements 1.2, 1.5, 1.6**
  it('Property 1: hook decision equals authority decision', () => {
    fc.assert(
      fc.property(chain, fc.subarray([...PREFIXES], { minLength: 1 }), rawPath, (steps, base, p) => {
        const token = build(steps, base);
        const decision = decide(event(p), 'tok', authorizeWith(token), 'posix');
        const res = toResource(p, CWD, 'posix');
        const expected =
          res.ok &&
          authority.authorize(token, { server: 'kiro', tool: 'write', resource: res.resource, now: new Date() })
            .verdict === 'ALLOW';
        expect(decision.allow).toBe(expected);
      }),
    );
  });

  // Feature: kiro-integration, Property 2: Rejected or out-of-prefix paths are always blocked
  // **Validates: Requirements 1.3, 1.4**
  it('Property 2: rejected or out-of-prefix paths are always blocked', () => {
    fc.assert(
      fc.property(fc.constantFrom(...PREFIXES), rawPath, (prefix, p) => {
        const token = build([], [prefix]);
        const decision = decide(event(p), 'tok', authorizeWith(token), 'posix');
        const res = toResource(p, CWD, 'posix');
        const norm = res.ok ? normalizeResource(res.resource) : undefined;
        if (!norm || !norm.ok || !norm.path.startsWith(prefix)) {
          expect(decision.allow).toBe(false);
        }
        if (decision.allow) {
          expect(norm?.ok).toBe(true);
          expect(norm?.ok && norm.path.startsWith(prefix)).toBe(true);
        }
      }),
    );
  });

  // Feature: kiro-integration, Property 3: Paths outside the workspace never produce a resource
  // **Validates: Requirements 1.1**
  it('Property 3: paths outside the workspace never produce a resource', () => {
    const safe = fc.stringMatching(/^[A-Za-z0-9_-]{1,8}$/);
    const segs = fc.array(safe, { minLength: 1, maxLength: 4 });
    fc.assert(
      fc.property(segs, segs, fc.boolean(), fc.boolean(), (cwdSegs, restSegs, win, upper) => {
        const sep = win ? '\\' : '/';
        const cwd = win ? `C:\\${cwdSegs.join('\\')}` : `/${cwdSegs.join('/')}`;
        const inside = `${cwd}${sep}${restSegs.join(sep)}`;
        const given = win && upper ? inside.toUpperCase() : inside;
        const platform = win ? 'win32' : 'posix';
        const rest = restSegs.join('/');
        const expectedRest = win && upper ? rest.toUpperCase() : rest;
        expect(toResource(given, cwd, platform)).toEqual({ ok: true, resource: `/${expectedRest}` });

        // A different root, or a sibling directory sharing the cwd text as a prefix.
        const outside = [
          win ? `D:\\${restSegs.join('\\')}` : `/zz-other/${restSegs.join('/')}`,
          `${cwd}x${sep}${restSegs.join(sep)}`,
        ];
        for (const o of outside) {
          expect(toResource(o, cwd, platform)).toEqual({ ok: false, reason: 'outside_workspace' });
        }
      }),
    );
  });
});
