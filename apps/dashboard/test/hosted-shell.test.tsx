// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsoleApiError, createConsoleApi } from '../src/console/consoleApi';
import { HOSTED_ROUTES, KEY_STORAGE_KEY } from '../src/console/hosted/hostedApi';
import { HostedApp } from '../src/console/hosted/HostedApp';
import { axeViolations, setWidth } from './console-axe';
import { makeFakeConsoleApi } from './console-fake-api';
import { makeFakeApprovalsApi } from './console-approvals-fake';
import { fakeHostedApi, KEY, memoryStorage } from './hosted-fake';
import { openMoreTab } from './console-more';

afterEach(cleanup);

function signedIn(extra: Parameters<typeof fakeHostedApi>[0] = {}, storage = memoryStorage()) {
  storage.setItem(KEY_STORAGE_KEY, KEY);
  const fake = makeFakeConsoleApi();
  const utils = render(<HostedApp storage={storage} api={fakeHostedApi(extra)} makeConsoleApi={() => fake} />);
  return { storage, fake, ...utils };
}

describe('hosted shell', () => {
  it('hides the stdio controls and keeps the http form', async () => {
    signedIn();
    await screen.findByText('Add an http server');
    expect(screen.queryByText(/local command/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Review command' })).toBeNull();
    expect(screen.getByLabelText('Server name')).toBeTruthy();
  });

  it('reuses the console views', async () => {
    signedIn();
    await openMoreTab('Tools');
    await screen.findByText('Approve search');
  });

  it('shows the Approvals tab when an approvals api is given', async () => {
    const storage = memoryStorage();
    storage.setItem(KEY_STORAGE_KEY, KEY);
    render(
      <HostedApp storage={storage} api={fakeHostedApi()} makeConsoleApi={() => makeFakeConsoleApi()} makeApprovals={() => makeFakeApprovalsApi()} />,
    );
    await openMoreTab('Approvals');
    await screen.findByText('Nothing is waiting for approval.');
  });

  it('forgets the key only after a second click', async () => {
    const { storage } = signedIn();
    (screen.getByText('Workspace settings').closest('details') as HTMLDetailsElement).open = true;
    fireEvent.click(screen.getByRole('button', { name: 'Forget key on this device' }));
    expect(storage.map.get(KEY_STORAGE_KEY)).toBe(KEY);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm forget key' }));
    expect(storage.map.size).toBe(0);
    await screen.findByRole('button', { name: 'Create workspace' });
  });

  it('rotates the key, shows the new one once, and stores it', async () => {
    const { storage } = signedIn();
    (screen.getByText('Workspace settings').closest('details') as HTMLDetailsElement).open = true;
    fireEvent.click(screen.getByRole('button', { name: 'Rotate key' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm rotate key' }));
    await screen.findByRole('dialog');
    const box = screen.getByLabelText('Workspace key') as HTMLTextAreaElement;
    expect(box.value).toBe('uiw1.abc.NEWNEWNEW');
    expect(storage.map.get(KEY_STORAGE_KEY)).toBe('uiw1.abc.NEWNEWNEW');
    fireEvent.click(screen.getByRole('button', { name: 'I saved my key' }));
    expect(document.body.innerHTML).not.toContain('NEWNEWNEW');
  });

  it('returns to the landing page with a note when the server answers 401', async () => {
    const storage = memoryStorage();
    storage.setItem(KEY_STORAGE_KEY, KEY);
    render(
      <HostedApp
        storage={storage}
        api={fakeHostedApi()}
        makeConsoleApi={(_k, drop) => ({
          ...makeFakeConsoleApi(),
          listServers: async () => {
            drop();
            throw new ConsoleApiError(401, 'unauthorized');
          },
        })}
      />,
    );
    await screen.findByText(/workspace is no longer available/);
    expect(storage.map.size).toBe(0);
  });

  it('returns to workspace setup when hosted workspace info reports a missing workspace', async () => {
    const onUnauthorized = vi.fn();
    const fetchFn = vi.fn(async () => new Response('{"error":"not_found"}', { status: 404 }));
    const api = createConsoleApi({ session: KEY, base: HOSTED_ROUTES.consoleBase, fetch: fetchFn as typeof fetch, onUnauthorized });
    await expect(api.listServers()).rejects.toThrow();
    expect(onUnauthorized).not.toHaveBeenCalled();
    await expect(api.info()).rejects.toThrow();
    expect(onUnauthorized).toHaveBeenCalledOnce();
  });
  it('sends console calls under /api/ws with the bearer key and no cookies', async () => {
    const fetchFn = vi.fn(async () => new Response('[]', { status: 200 }));
    const api = createConsoleApi({ session: KEY, base: HOSTED_ROUTES.consoleBase, fetch: fetchFn as unknown as typeof fetch });
    await api.listTools('a b');
    await api.usage();
    const calls = fetchFn.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map((c) => c[0])).toEqual(['/api/ws/servers/a%20b/tools', '/api/ws/usage']);
    expect((calls[0]![1].headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    expect(calls[0]![1].credentials).toBe('omit');
  });

  it.each([375, 1280])('has zero axe violations at %i px (signed in)', async (width) => {
    setWidth(width);
    const { container } = signedIn();
    await screen.findByText('Target:', { exact: false });
    expect(await axeViolations(container)).toEqual([]);
    (screen.getByText('Workspace settings').closest('details') as HTMLDetailsElement).open = true;
    fireEvent.click(screen.getByRole('button', { name: 'Rotate key' }));
    await waitFor(() => screen.getByRole('button', { name: 'Confirm rotate key' }));
    expect(await axeViolations(container)).toEqual([]);
  });

  it('puts every control in the tab order (buttons and inputs, no tabindex traps)', async () => {
    const { container } = signedIn();
    await screen.findByText('Target:', { exact: false });
    expect(container.querySelectorAll('[tabindex]:not([tabindex="-1"])').length).toBe(0);
    expect(container.querySelectorAll('[style]').length).toBe(0);
  });
});
