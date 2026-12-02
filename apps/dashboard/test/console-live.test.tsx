// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuditRow, LiveEvent, LiveSourceStatus } from '@uninvited/gateway/console-types';
import { ConsoleApp } from '../src/console/ConsoleApp';
import { ConsoleApiError } from '../src/console/consoleApi';
import { createLiveApi, type LiveApi } from '../src/console/liveApi';
import { LiveView } from '../src/console/LiveView';
import { MAX_NOTES, createFrameParser, parseLiveEvent } from '../src/console/liveModel';
import { axeViolations, setWidth } from './console-axe';
import { makeFakeConsoleApi } from './console-fake-api';
import { openMoreTab } from './console-more';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

interface FakeLive extends LiveApi {
  history: AuditRow[];
  push(e: LiveEvent): void;
  open(): void;
  close(): void;
  fail(err: unknown): void;
  configured: Array<{ url: string; session?: string | undefined }>;
  sourceStatus: LiveSourceStatus['status'];
  streams: number;
}

function makeFakeLive(): FakeLive {
  let onEvent: ((e: LiveEvent) => void) | null = null;
  let onOpen: (() => void) | null = null;
  let finish: { resolve: () => void; reject: (e: unknown) => void } | null = null;
  const f: FakeLive = {
    history: [
      { ts: '2026-01-01T10:00:00Z', kind: 'call', alias: 'crypt', tool: 'read_file', verdict: 'ALLOW', reasons: [] },
      { ts: '2026-01-01T10:01:00Z', kind: 'call', alias: 'crypt', tool: 'search', verdict: 'DENY', reasons: ['tool_changed'] },
      { ts: '2026-01-01T10:02:00Z', kind: 'list', alias: 'mailer', reasons: [] },
    ],
    configured: [],
    sourceStatus: 'connected',
    streams: 0,
    async auditHistory() {
      return f.history;
    },
    async configureSource(url, session) {
      f.configured.push({ url, session });
      return { status: f.sourceStatus };
    },
    async disconnectSource() {
      return { status: 'idle' };
    },
    stream(ev, open, signal) {
      f.streams += 1;
      onEvent = ev;
      onOpen = open;
      return new Promise<void>((resolve, reject) => {
        finish = { resolve, reject };
        signal.addEventListener('abort', () => resolve());
      });
    },
    push: (e) => onEvent?.(e),
    open: () => onOpen?.(),
    close: () => finish?.resolve(),
    fail: (e) => finish?.reject(e),
  };
  return f;
}

async function renderView(live = makeFakeLive()) {
  const view = render(<LiveView live={live} />);
  await screen.findByRole('table');
  return { live, ...view };
}

const status = () => screen.getByRole('status').getAttribute('data-status');

describe('Live view', () => {
  it('merges audit history into notes and a text table, newest first', async () => {
    await renderView();
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(rows[0]!.textContent).toContain('mailer');
    expect(rows[1]!.textContent).toContain('call denied');
    expect(rows[1]!.textContent).toContain('tool_changed');
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('table below');
  });

  it('shows idle, connecting, connected, disconnected and unauthorized', async () => {
    const live = makeFakeLive();
    render(<LiveView live={live} />);
    expect(status()).toBe('connecting');
    act(() => live.open());
    expect(status()).toBe('connected');
    act(() => live.close());
    await waitFor(() => expect(status()).toBe('disconnected'));
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    act(() => live.open());
    act(() => live.fail(new ConsoleApiError(401, 'error')));
    await waitFor(() => expect(status()).toBe('unauthorized'));
    expect(screen.getByRole('status').textContent).toContain('Unauthorized');
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    act(() => live.open());
    fireEvent.click(screen.getByRole('button', { name: 'Stop listening' }));
    expect(status()).toBe('idle');
    expect(screen.getByRole('button', { name: 'Listen' })).toBeTruthy();
  });

  it('adds live events as notes and shows the gateway source being unauthorized', async () => {
    const { live } = await renderView();
    act(() => live.open());
    act(() => live.push({ kind: 'call_denied', ts: '2026-01-01T11:00:00Z', alias: 'crypt', tool: 'delete', reason: 'tool_unmapped' }));
    expect(within(screen.getByRole('table')).getAllByRole('row')[1]!.textContent).toContain('tool_unmapped');
    live.sourceStatus = 'unauthorized';
    fireEvent.change(screen.getByLabelText('Gateway events URL'), { target: { value: 'http://127.0.0.1:8787/events' } });
    fireEvent.change(screen.getByLabelText('Gateway session (optional)'), { target: { value: 'sess' } });
    fireEvent.click(screen.getByRole('button', { name: 'Watch this gateway' }));
    await waitFor(() => expect(status()).toBe('unauthorized'));
    expect(live.configured).toEqual([{ url: 'http://127.0.0.1:8787/events', session: 'sess' }]);
    expect((screen.getByLabelText('Gateway session (optional)') as HTMLInputElement).value).toBe('');
  });

  it('filters by kind, tool, and server', async () => {
    await renderView();
    const rowCount = () => within(screen.getByRole('table')).getAllByRole('row').length - 1;
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'call_denied' } });
    expect(rowCount()).toBe(1);
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Server'), { target: { value: 'crypt' } });
    expect(rowCount()).toBe(2);
    fireEvent.change(screen.getByLabelText('Tool'), { target: { value: 'read_file' } });
    expect(rowCount()).toBe(1);
  });

  it('keeps at most MAX_NOTES events in memory', async () => {
    const { live } = await renderView();
    act(() => live.open());
    act(() => {
      for (let i = 0; i < MAX_NOTES + 50; i++) {
        live.push({ kind: 'call_allowed', ts: new Date(Date.UTC(2026, 1, 1, 0, 0, i)).toISOString(), alias: 'a', tool: 't' });
      }
    });
    expect(within(screen.getByRole('table')).getAllByRole('row').length - 1).toBe(MAX_NOTES);
  });

  it('puts no style attribute in the DOM', async () => {
    const { container } = await renderView();
    expect(container.querySelector('[style]')).toBeNull();
  });

  it('only animates new notes when motion is allowed', () => {
    const css = readFileSync(resolve(process.cwd(), 'src', 'console', 'console.css'), 'utf8');
    const at = css.indexOf('@media (prefers-reduced-motion: no-preference)');
    expect(at).toBeGreaterThan(-1);
    expect(css.slice(0, at)).not.toContain('animation:');
  });

  it.each([375, 1280])('has zero axe violations at %i px', async (width) => {
    setWidth(width);
    const live = makeFakeLive();
    const { container } = await renderView(live);
    act(() => live.open());
    expect(await axeViolations(container)).toEqual([]);
    act(() => live.close());
    await waitFor(() => expect(status()).toBe('disconnected'));
    expect(await axeViolations(container)).toEqual([]);
  });

  it('is a tab of the console shell when a live api is given', async () => {
    render(<ConsoleApp api={makeFakeConsoleApi()} live={makeFakeLive()} />);
    await openMoreTab('Live');
    await screen.findByRole('heading', { name: 'Live' });
  });
});

describe('live model and http api', () => {
  it('parses frames split across chunks and drops bad ones', () => {
    const feed = createFrameParser();
    expect(feed('data: {"kind":"a",')).toEqual([]);
    expect(feed('"ts":"t"}\r\n\r\ndata: x\n\n')).toEqual(['{"kind":"a","ts":"t"}', 'x']);
    expect(parseLiveEvent('x')).toBeNull();
    expect(parseLiveEvent('{"kind":"a","ts":"t","args":"secret"}')).toEqual({ kind: 'a', ts: 't' });
  });

  it('streams with the session in the Authorization header, never in the URL', async () => {
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode('data: {"kind":"call_allowed","ts":"2026-01-01T00:00:00Z"}\n\n'));
        c.close();
      },
    });
    const fetchFn = vi.fn(async () => new Response(body, { status: 200 }));
    const api = createLiveApi({ session: 'SESSION-VALUE', fetch: fetchFn as unknown as typeof fetch });
    const got: LiveEvent[] = [];
    const opened = vi.fn();
    await api.stream((e) => got.push(e), opened, new AbortController().signal);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/live');
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer SESSION-VALUE');
    expect(opened).toHaveBeenCalled();
    expect(got).toEqual([{ kind: 'call_allowed', ts: '2026-01-01T00:00:00Z' }]);
  });

  it('rejects a refused stream and reports the 401', async () => {
    const onUnauthorized = vi.fn();
    const api = createLiveApi({
      session: 's',
      onUnauthorized,
      fetch: (async () => new Response('', { status: 401 })) as unknown as typeof fetch,
    });
    await expect(api.stream(() => {}, () => {}, new AbortController().signal)).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalled();
  });
});
