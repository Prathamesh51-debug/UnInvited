// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsoleApp } from '../src/console/ConsoleApp';
import { ConsoleApiError } from '../src/console/consoleApi';
import { axeViolations, setWidth } from './console-axe';
import { FAKE_WEBHOOK_SECRET, makeFakeConsoleApi } from './console-fake-api';
import { openMoreTab } from './console-more';

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

async function openWebhooks(api = makeFakeConsoleApi(), hosted = false) {
  const view = render(<ConsoleApp api={api} hosted={hosted} />);
  await openMoreTab('Webhooks');
  await screen.findByRole('heading', { name: 'Webhooks' });
  return { api, ...view };
}

const secretOnPage = (container: HTMLElement) =>
  container.textContent!.includes(FAKE_WEBHOOK_SECRET) ||
  [...container.querySelectorAll('textarea,input')].some((e) => (e as HTMLInputElement).value.includes(FAKE_WEBHOOK_SECRET));

async function createOne(api = makeFakeConsoleApi()) {
  const ctx = await openWebhooks(api);
  fireEvent.change(screen.getByLabelText('Webhook URL'), { target: { value: 'https://hooks.example.com/x' } });
  fireEvent.change(screen.getByLabelText('Format'), { target: { value: 'slack' } });
  fireEvent.click(screen.getByLabelText('Call denied'));
  fireEvent.click(screen.getByRole('button', { name: 'Create webhook' }));
  await screen.findByRole('dialog');
  return ctx;
}

describe('Webhooks view', () => {
  it('shows the secret once, then forgets it and any storage copy', async () => {
    const { api, container } = await createOne();
    expect(api.calls.some((c) => c.startsWith('createWebhook') && c.includes('"slack"') && c.includes('call_denied'))).toBe(true);
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('only time the signing secret is shown');
    expect(secretOnPage(container)).toBe(true);
    expect(screen.getByRole('button', { name: 'Copy secret' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close and forget the secret' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(secretOnPage(container)).toBe(false);
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(FAKE_WEBHOOK_SECRET);
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(FAKE_WEBHOOK_SECRET);
    await screen.findByText('https://hooks.example.com/x');
    expect(screen.getByText(/Format: Slack/)).toBeTruthy();
  });

  it('lists a disabled webhook and removes only after confirm', async () => {
    const api = makeFakeConsoleApi();
    api.webhooks = [
      {
        id: 'wh9',
        url: 'https://hooks.example.com/a',
        format: 'discord',
        subscribedTypes: ['tool_changed', 'identity_changed'],
        createdAtMs: 1,
        disabledAtMs: 2,
      },
    ];
    await openWebhooks(api);
    expect(screen.getByText(/Disabled after repeated failed deliveries/)).toBeTruthy();
    expect(screen.getByText(/Events: Tool changed, Server identity changed/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove https://hooks.example.com/a' }));
    expect(api.calls).not.toContain('removeWebhook wh9');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm remove https://hooks.example.com/a' }));
    await waitFor(() => expect(api.calls).toContain('removeWebhook wh9'));
    await screen.findByText(/No webhooks yet/);
  });

  it.each([
    ['policy_denied', 'The upstream policy refused this URL.'],
    ['too_many', 'This workspace reached a limit.'],
    ['invalid_input', 'Check the values you entered.'],
  ])('shows a fixed message for %s', async (code, text) => {
    const api = makeFakeConsoleApi();
    await openWebhooks(api);
    api.failNext = new ConsoleApiError(400, code);
    fireEvent.change(screen.getByLabelText('Webhook URL'), { target: { value: 'https://hooks.example.com/x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create webhook' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(text);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([375, 1280])('has no axe violations at %i px, with the dialog open, local and hosted', async (width) => {
    setWidth(width);
    for (const hosted of [false, true]) {
      const { container, unmount } = await createOne();
      expect(await axeViolations(container)).toEqual([]);
      unmount();
      const second = await openWebhooks(makeFakeConsoleApi(), hosted);
      expect(await axeViolations(second.container)).toEqual([]);
      expect(second.container.querySelectorAll('[style]').length).toBe(0);
      second.unmount();
    }
  });
});
