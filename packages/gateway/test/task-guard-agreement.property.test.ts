import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuthority, loadOrCreateRootKey, normalizeResource } from '@uninvited/authority';
import type { Authority, Invitation } from '@uninvited/authority';
import { decide, toResource } from '../../../scripts/hooks/guard-write-lib.mjs';
import { PROTECTED_PREFIXES } from '../src/task-scope.js';

const CWD = '/ws';
const NOW = new Date('2026-12-01T12:00:00Z');
const BASE_PREFIXES = ['/', '/src/', '/src/app/', '/docs/kiro-journal/', '/.uninvited/', '/.kiro/', '/srcx/'] as const;
const NARROW_PREFIXES = ['/src/', '/src/app/', '/docs/', '/docs/kiro-journal/', '/.uninvited/', '/srcx/'] as const;

let authority: Authority;
let keyDir: string;
let rootKey: Awaited<ReturnType<typeof loadOrCreateRootKey>>;

beforeAll(async () => {
  authority = await createAuthority({ now: () => NOW });
  keyDir = await mkdtemp(path.join(tmpdir(), 'uninvited-agree-'));
  rootKey = await loadOrCreateRootKey(authority.biscuit, keyDir);
});
afterAll(async () => {
  await rm(keyDir, { recursive: true, force: true });
});

const hostile = ['..', '.', '', '%2F', '%2f', '%5C', '%252F', '%2e%2e', '\\', '\0', '\n', '. ', ' .', '...'];
const segment = fc.oneof(
  fc.constantFrom('src', 'app', 'docs', 'kiro-journal', 'srcx', 'a.ts', 'x'),
  fc.constantFrom('.uninvited', '.UNINVITED', '.kiro', 'settings', '.git', '.Git'),
  fc.constantFrom(...hostile),
);
const rawPath = fc
  .tuple(fc.constantFrom('rel', 'abs'), fc.array(segment, { minLength: 1, maxLength: 6 }))
  .map(([kind, segs]) => (kind === 'abs' ? `${CWD}/${segs.join('/')}` : segs.join('/')));

type Step = { kind: 'prefix'; v: string[] } | { kind: 'budget'; n: number };
const step: fc.Arbitrary<Step> = fc.oneof(
  fc.subarray([...NARROW_PREFIXES], { minLength: 1 }).map((v) => ({ kind: 'prefix' as const, v })),
  fc.integer({ min: 1, max: 3 }).map((n) => ({ kind: 'budget' as const, n })),
);

function build(base: readonly string[], maxCalls: number, steps: Step[]): Invitation {
  // Same shape as task-start: one kiro__write invitation, call budget in a first narrowing block.
  let token = authority.invite(rootKey.privateKey, {
    tools: ['kiro__write'],
    resourcePrefixes: base,
    expiresAt: new Date(NOW.getTime() + 3_600_000),
  });
  token = authority.narrow(token, { maxCalls });
  for (const s of steps) {
    token = authority.narrow(token, s.kind === 'prefix' ? { resourcePrefixes: s.v } : { maxCalls: s.n });
  }
  return token;
}

const event = (p: string) => ({ tool_name: 'write', tool_input: { path: p }, cwd: CWD });

function lowerProtected(resource: string): boolean {
  const n = normalizeResource(resource);
  if (!n.ok) return false;
  const lower = n.path.toLowerCase();
  // design.md: a prefix test plus the exact directory name (`/.uninvited` itself is protected).
  return PROTECTED_PREFIXES.some((p) => lower.startsWith(p) || lower === p.slice(0, -1));
}

describe('task token guard properties', () => {
  // Feature: kiro-task-invitations, Property 4: Guard decision equals authority decision
  // **Validates: Requirements 7.1, 7.3, 7.4**
  // Protected paths are the stated exception: the guard blocks them whatever the token allows, so the
  // expectation there is "blocked", not the authority verdict.
  it('Property 4: guard decision equals authority decision', () => {
    fc.assert(
      fc.property(
        fc.subarray([...BASE_PREFIXES], { minLength: 1 }),
        fc.integer({ min: 1, max: 4 }),
        fc.array(step, { maxLength: 3 }),
        fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
        fc.array(rawPath, { minLength: 1, maxLength: 8 }),
        (base, maxCalls, steps, revokeFlags, paths) => {
          const token = build(base, maxCalls, steps);
          const ids = token.revocationIds;
          const revoked = new Set(ids.filter((_, i) => revokeFlags[i] === true));
          const budgets = authority
            .blockBudgets(token)
            .flatMap((b) => (b.maxCalls === undefined ? [] : [{ id: b.revocationId, max: b.maxCalls }]));

          // Authority side, used by the guard as `check --spend` would be: revocation, authorize, budget.
          const guardCounts = new Map<string, number>();
          const runCheck = (resource: string) => {
            if (ids.some((id) => revoked.has(id))) return { code: 1, stdout: 'DENY revoked\n' };
            const r = authority.authorize(token, { server: 'kiro', tool: 'write', resource, now: NOW });
            if (r.verdict !== 'ALLOW') return { code: 1, stdout: 'DENY\n' };
            const taken: string[] = [];
            for (const b of budgets) {
              const n = (guardCounts.get(b.id) ?? 0) + 1;
              guardCounts.set(b.id, n);
              taken.push(b.id);
              if (n > b.max) {
                for (const t of taken) guardCounts.set(t, (guardCounts.get(t) ?? 1) - 1);
                return { code: 1, stdout: 'DENY budget\n' };
              }
            }
            return { code: 0, stdout: `ALLOW blocks=${r.blocks}\n` };
          };

          // Reference model, written separately: spends only after a non-protected ALLOW.
          const modelCounts = new Map<string, number>();
          for (const p of paths) {
            const decision = decide(event(p), 'tok', runCheck, 'posix', { status: 'active' });
            const res = toResource(p, CWD, 'posix');
            let expected = false;
            if (res.ok && !lowerProtected(res.resource)) {
              const anyRevoked = ids.some((id) => revoked.has(id));
              const verdict = authority.authorize(token, { server: 'kiro', tool: 'write', resource: res.resource, now: NOW });
              if (!anyRevoked && verdict.verdict === 'ALLOW') {
                const within = budgets.every((b) => (modelCounts.get(b.id) ?? 0) + 1 <= b.max);
                if (within) {
                  for (const b of budgets) modelCounts.set(b.id, (modelCounts.get(b.id) ?? 0) + 1);
                  expected = true;
                }
              }
            }
            if (res.ok && lowerProtected(res.resource)) expect(decision.allow).toBe(false);
            expect(decision.allow).toBe(expected);
          }
        },
      ),
    );
  });
});
