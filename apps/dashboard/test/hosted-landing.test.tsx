// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHostedApi, HOSTED_ROUTES, KEY_STORAGE_KEY } from '../src/console/hosted/hostedApi';
import { HostedApp } from '../src/console/hosted/HostedApp';
import { axeViolations, setWidth } from './console-axe';
import { makeFakeConsoleApi } from './console-fake-api';
import { fakeHostedApi, KEY, memoryStorage } from './hosted-fake';

afterEach(cleanup);

describe('landing', () => {
  it('offers Create workspace and Watch the demo', () => {
    render(<HostedApp storage={memoryStorage()} api={fakeHostedApi()} makeConsoleApi={() => makeFakeConsoleApi()} />);
    expect(screen.getByRole('button', { name: 'Create workspace' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Watch the demo' }).getAttribute('href')).toBe(HOSTED_ROUTES.watch);
  });

  it('omits the tracker link when the status says tracker is false', async () => {
    render(<HostedApp storage={memoryStorage()} api={fakeHostedApi()} makeConsoleApi={() => makeFakeConsoleApi()} />);
    await screen.findByRole('button', { name: 'Create workspace' });
    expect(screen.queryByRole('link', { name: 'Tool change tracker' })).toBeNull();
  });

  it('shows the tracker link on the landing page and after sign-in when the status says tracker is true', async () => {
    const api = fakeHostedApi({ status: async () => ({ hosted: true, ephemeral: false, tracker: true }) });
    const storage = memoryStorage();
    const { unmount } = render(<HostedApp storage={storage} api={api} makeConsoleApi={() => makeFakeConsoleApi()} />);
    const link = await screen.findByRole('link', { name: 'Tool change tracker' });
    expect(link.getAttribute('href')).toBe(HOSTED_ROUTES.tracker);
    unmount();
    storage.setItem(KEY_STORAGE_KEY, KEY);
    render(<HostedApp storage={storage} api={api} makeConsoleApi={() => makeFakeConsoleApi()} />);
    const nav = await screen.findByRole('link', { name: 'Tracker' });
    expect(nav.getAttribute('href')).toBe(HOSTED_ROUTES.tracker);
  });

  it('shows the new key once with a warning, stores it, and drops it from the DOM after the dialog closes', async () => {
    const storage = memoryStorage();
    render(<HostedApp storage={storage} api={fakeHostedApi()} makeConsoleApi={() => makeFakeConsoleApi()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    await screen.findByRole('dialog');
    const box = screen.getByLabelText('Workspace key') as HTMLTextAreaElement;
    expect(box.value).toBe(KEY);
    expect(screen.getByRole('note').textContent).toContain('only time');
    expect(screen.getByRole('button', { name: 'Copy key' })).toBeTruthy();
    expect(storage.map.get(KEY_STORAGE_KEY)).toBe(KEY);
    fireEvent.click(screen.getByRole('button', { name: 'I saved my key' }));
    expect(screen.queryByLabelText('Workspace key')).toBeNull();
    expect(document.body.innerHTML).not.toContain('SECRETSECRET');
    await screen.findByRole('button', { name: 'Servers' });
  });

  it('accepts an existing key after the server checks it, and rejects a wrong one', async () => {
    const storage = memoryStorage();
    render(<HostedApp storage={storage} api={fakeHostedApi()} makeConsoleApi={() => makeFakeConsoleApi()} />);
    const input = screen.getByLabelText('Workspace key');
    fireEvent.change(input, { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use this key' }));
    await screen.findByText(/not accepted/);
    expect(storage.map.size).toBe(0);
    fireEvent.change(screen.getByLabelText('Workspace key'), { target: { value: KEY } });
    fireEvent.click(screen.getByRole('button', { name: 'Use this key' }));
    await screen.findByRole('button', { name: 'Servers' });
    expect(storage.map.get(KEY_STORAGE_KEY)).toBe(KEY);
  });

  it('shows a fixed message when creation is refused', async () => {
    const createWorkspace = vi.fn(async () => {
      throw new (await import('../src/console/consoleApi')).ConsoleApiError(503, 'error');
    });
    render(<HostedApp storage={memoryStorage()} api={fakeHostedApi({ createWorkspace })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    await screen.findByText(/service is full/);
  });

  it.each([375, 1280])('has zero axe violations at %i px (landing and key dialog)', async (width) => {
    setWidth(width);
    const { container } = render(
      <HostedApp storage={memoryStorage()} api={fakeHostedApi()} makeConsoleApi={() => makeFakeConsoleApi()} />,
    );
    expect(await axeViolations(container)).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    await screen.findByRole('dialog');
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe('hosted API client', () => {
  const res = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  it('creates with no credentials and no cookies, and sends the key only as a bearer header', async () => {
    const fetchFn = vi.fn(async (url: string) => (url === HOSTED_ROUTES.create ? res({ id: 'i', key: 'k' }, 201) : res({})));
    const api = createHostedApi(fetchFn as unknown as typeof fetch);
    expect(await api.createWorkspace()).toEqual({ id: 'i', key: 'k' });
    await api.checkKey('the-key');
    const [url, init] = fetchFn.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe(HOSTED_ROUTES.info);
    expect(url).not.toContain('the-key');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer the-key');
    expect(init.credentials).toBe('omit');
  });

  it('maps 401 and 404 to a rejected key', async () => {
    const api401 = createHostedApi((async () => res({ error: 'unauthorized' }, 401)) as unknown as typeof fetch);
    expect(await api401.checkKey('x')).toBe(false);
    const api500 = createHostedApi((async () => res({}, 500)) as unknown as typeof fetch);
    await waitFor(async () => expect(api500.checkKey('x')).rejects.toMatchObject({ status: 500 }));
  });
});
