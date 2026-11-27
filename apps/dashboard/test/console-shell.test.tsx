// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsoleApp, ConsoleRoot } from '../src/console/ConsoleApp';
import { bootstrapSession, createConsoleApi, SESSION_KEY, type SessionEnv } from '../src/console/consoleApi';
import { axeViolations, setWidth } from './console-axe';
import { makeFakeConsoleApi } from './console-fake-api';
import { makeFakeApprovalsApi } from './console-approvals-fake';
import type { LiveApi } from '../src/console/liveApi';
import { createApprovalsApi } from '../src/console/approvalsApi';

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

function memoryStorage(): SessionEnv['storage'] & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('session bootstrap', () => {
  it('exchanges the fragment secret, strips it from the address bar first, and keeps the session in storage', async () => {
    const storage = memoryStorage();
    const replaceState = vi.fn();
    const order: string[] = [];
    replaceState.mockImplementation(() => order.push('replace'));
    const fetchFn = vi.fn(async () => {
      order.push('fetch');
      return jsonResponse({ session: 'sess-1' });
    });
    const out = await bootstrapSession({
      fetch: fetchFn as unknown as typeof fetch,
      storage,
      location: { hash: '#secret=abc123', pathname: '/', search: '' },
      history: { replaceState },
    });
    expect(out).toEqual({ session: 'sess-1' });
    expect(order).toEqual(['replace', 'fetch']);
    expect(replaceState).toHaveBeenCalledWith(null, '', '/');
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/session');
    expect(url).not.toContain('abc123');
    expect(JSON.parse(init.body as string)).toEqual({ secret: 'abc123' });
    expect(init.credentials).toBe('omit');
    expect(storage.map.get(SESSION_KEY)).toBe('sess-1');
  });

  it('strips the fragment and reports a rejected exchange without keeping a session', async () => {
    const storage = memoryStorage();
    const replaceState = vi.fn();
    const out = await bootstrapSession({
      fetch: (async () => jsonResponse({ error: 'unauthorized' }, 401)) as unknown as typeof fetch,
      storage,
      location: { hash: '#secret=used', pathname: '/', search: '?x=1' },
      history: { replaceState },
    });
    expect(out).toEqual({ session: null, reason: 'rejected' });
    expect(replaceState).toHaveBeenCalledWith(null, '', '/?x=1');
    expect(storage.map.size).toBe(0);
  });

  it('reuses a stored session when there is no fragment and sends no request', async () => {
    const storage = memoryStorage();
    storage.setItem(SESSION_KEY, 'kept');
    const fetchFn = vi.fn();
    const replaceState = vi.fn();
    const out = await bootstrapSession({
      fetch: fetchFn as unknown as typeof fetch,
      storage,
      location: { hash: '', pathname: '/', search: '' },
      history: { replaceState },
    });
    expect(out).toEqual({ session: 'kept' });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();
  });
});

describe('API client', () => {
  it('sends the session as a bearer header, never in the URL, with no cookies', async () => {
    const fetchFn = vi.fn(async () => jsonResponse([]));
    const api = createConsoleApi({ session: 'sess-9', fetch: fetchFn as unknown as typeof fetch });
    await api.listTools('a b');
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/servers/a%20b/tools');
    expect(url).not.toContain('sess-9');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sess-9');
    expect(init.credentials).toBe('omit');
  });

  it('calls onUnauthorized on 401 and the root then asks for a new URL', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ error: 'unauthorized' }, 401));
    const onUnauthorized = vi.fn();
    const api = createConsoleApi({ session: 's', fetch: fetchFn as unknown as typeof fetch, onUnauthorized });
    await expect(api.listServers()).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledOnce();

    render(<ConsoleRoot initialSession={null} />);
    expect(screen.getByRole('status').textContent).toContain('uninvited ui');
  });

  it('drops the session in the root when the API reports 401', async () => {
    window.sessionStorage.setItem(SESSION_KEY, 's');
    render(
      <ConsoleRoot
        initialSession="s"
        makeApi={(_s, drop) => ({
          ...makeFakeConsoleApi(),
          listServers: async () => {
            drop();
            return [];
          },
        })}
      />,
    );
    await screen.findByText(/No session/);
    expect(window.sessionStorage.getItem(SESSION_KEY)).toBeNull();
  });
});

describe('shell', () => {
  it('switches views with buttons and marks the current one', async () => {
    render(<ConsoleApp api={makeFakeConsoleApi()} />);
    const servers = screen.getByRole('button', { name: 'Servers' });
    const tools = screen.getByRole('button', { name: 'Tools' });
    expect(servers.getAttribute('aria-current')).toBe('page');
    fireEvent.click(tools);
    expect(tools.getAttribute('aria-current')).toBe('page');
    await screen.findByRole('heading', { name: 'Tools' });
  });

  it.each([375, 1280])('has zero axe violations at %i px', async (width) => {
    setWidth(width);
    const { container } = render(<ConsoleApp api={makeFakeConsoleApi()} />);
    await screen.findByText('Target:', { exact: false });
    expect(await axeViolations(container)).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    await screen.findByText('Approve search');
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe('Approvals tab', () => {
  const pending = {
    id: 'a'.repeat(32),
    alias: 'crypt',
    tool: 'read_file',
    argNames: ['path'],
    state: 'held' as const,
    expiresInMs: 15000,
  };

  it('is hidden without an approvals api and shown with one', async () => {
    const { unmount } = render(<ConsoleApp api={makeFakeConsoleApi()} />);
    expect(screen.queryByRole('button', { name: 'Approvals' })).toBeNull();
    unmount();
    render(<ConsoleApp api={makeFakeConsoleApi()} approvals={makeFakeApprovalsApi([pending])} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approvals' }));
    await screen.findByRole('heading', { name: 'crypt/read_file' });
  });

  it('refetches when an approval_ event arrives on the live stream', async () => {
    let emit: (kind: string) => void = () => undefined;
    const live = {
      stream: (onEvent: (e: { kind: string; ts: string }) => void) => {
        emit = (kind) => onEvent({ kind, ts: '2026-01-01T00:00:00Z' });
        return new Promise<void>(() => undefined);
      },
    } as unknown as LiveApi;
    const approvals = makeFakeApprovalsApi();
    render(<ConsoleApp api={makeFakeConsoleApi()} live={live} approvals={approvals} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approvals' }));
    await screen.findByText('Nothing is waiting for approval.');
    approvals.pending = [pending];
    act(() => emit('call_allowed'));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('heading', { name: 'crypt/read_file' })).toBeNull();
    act(() => emit('approval_requested'));
    await screen.findByRole('heading', { name: 'crypt/read_file' });
  });

  it('builds the local client under /api and the hosted base under /api/ws', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ pending: [] }));
    await createApprovalsApi({ session: 's', fetch: fetchFn as unknown as typeof fetch }).list();
    await createApprovalsApi({ session: 's', base: '/api/ws', fetch: fetchFn as unknown as typeof fetch }).list();
    expect((fetchFn.mock.calls as unknown as string[][]).map((c) => c[0])).toEqual([
      '/api/approvals',
      '/api/ws/approvals',
    ]);
  });

  it.each([375, 1280])('has zero axe violations at %i px', async (width) => {
    setWidth(width);
    const { container } = render(
      <ConsoleApp api={makeFakeConsoleApi()} approvals={makeFakeApprovalsApi([pending])} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Approvals' }));
    await screen.findByRole('heading', { name: 'crypt/read_file' });
    await screen.findByRole('heading', { name: /rules/i });
    expect(await axeViolations(container)).toEqual([]);
  });
});