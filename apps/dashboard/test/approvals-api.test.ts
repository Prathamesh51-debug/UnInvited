import { describe, expect, it } from 'vitest';
import { APPROVAL_ROUTES } from '@uninvited/gateway/console-types';
import type { ApprovalSettings } from '@uninvited/gateway/console-types';
import { createApprovalsApi } from '../src/console/approvalsApi.js';
import { ConsoleApiError, describeError } from '../src/console/consoleApi.js';

interface Seen {
  path: string;
  init: RequestInit;
}

function stub(status: number, body?: unknown): { fetch: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const f = (async (input: unknown, init?: RequestInit) => {
    seen.push({ path: String(input), init: init ?? {} });
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  }) as typeof fetch;
  return { fetch: f, seen };
}

const settings: ApprovalSettings = { rules: [{ tool: 'a/*' }], holdMs: 15000, graceMs: 60000, maxPending: 10 };

describe('createApprovalsApi', () => {
  it('list uses the table method and path with bearer and no credentials', async () => {
    const s = stub(200, { pending: [] });
    const api = createApprovalsApi({ session: 'sess', fetch: s.fetch });
    expect(await api.list()).toEqual({ pending: [] });
    const r = s.seen[0]!;
    expect(r.path).toBe(APPROVAL_ROUTES.list.path);
    expect(r.init.method).toBe(APPROVAL_ROUTES.list.method);
    expect((r.init.headers as Record<string, string>).Authorization).toBe('Bearer sess');
    expect(r.init.credentials).toBe('omit');
    expect(r.init.body).toBeUndefined();
  });

  it('decide posts the decision to the encoded id', async () => {
    const s = stub(200, { id: 'a/b', decision: 'allow' });
    const api = createApprovalsApi({ session: 'x', fetch: s.fetch });
    await api.decide('a/b', 'allow');
    const r = s.seen[0]!;
    expect(r.path).toBe('/api/approvals/a%2Fb/decision');
    expect(r.init.method).toBe(APPROVAL_ROUTES.decide.method);
    expect(JSON.parse(r.init.body as string)).toEqual({ decision: 'allow' });
  });

  it('getSettings and setSettings use the rules routes', async () => {
    const s = stub(200, settings);
    const api = createApprovalsApi({ session: 'x', fetch: s.fetch });
    expect(await api.getSettings()).toEqual(settings);
    expect(await api.setSettings(settings)).toEqual(settings);
    expect(s.seen[0]).toMatchObject({ path: APPROVAL_ROUTES.getRules.path, init: { method: 'GET' } });
    expect(s.seen[1]).toMatchObject({ path: APPROVAL_ROUTES.setRules.path, init: { method: 'PUT' } });
    expect(JSON.parse(s.seen[1]!.init.body as string)).toEqual(settings);
  });

  it('applies the base prefix', async () => {
    const s = stub(200, { pending: [] });
    const api = createApprovalsApi({ session: 'x', fetch: s.fetch, base: '/api/ws' });
    await api.list();
    await api.decide('i1', 'deny');
    await api.getSettings();
    expect(s.seen.map((r) => r.path)).toEqual([
      '/api/ws/approvals',
      '/api/ws/approvals/i1/decision',
      '/api/ws/approvals/rules',
    ]);
  });

  it.each([
    [404, 'not_found'],
    [409, 'conflict'],
    [400, 'invalid_input'],
  ])('maps %i %s to ConsoleApiError with a fixed message', async (status, code) => {
    const api = createApprovalsApi({ session: 'x', fetch: stub(status, { error: code }).fetch });
    const err = await api.decide('i', 'allow').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConsoleApiError);
    expect(err).toMatchObject({ status, code });
    expect(describeError(err)).not.toMatch(/^Request failed/);
  });

  it('calls onUnauthorized on 401 and uses code "error" for a non-JSON body', async () => {
    let called = 0;
    const f = (async () => new Response('nope', { status: 401 })) as typeof fetch;
    const api = createApprovalsApi({ session: 'x', fetch: f, onUnauthorized: () => void called++ });
    await expect(api.list()).rejects.toMatchObject({ status: 401, code: 'error' });
    expect(called).toBe(1);
  });
});
