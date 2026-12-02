// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsoleApp } from '../src/console/ConsoleApp';
import { ConsoleApiError } from '../src/console/consoleApi';
import { axeViolations, setWidth } from './console-axe';
import { makeFakeConsoleApi } from './console-fake-api';
import { openMoreTab } from './console-more';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function open(name: string, api = makeFakeConsoleApi()) {
  const view = render(<ConsoleApp api={api} />);
  if (name === 'Usage') await openMoreTab(name);
  else fireEvent.click(await screen.findByRole('button', { name }));
  return { api, ...view };
}

describe('Connect view', () => {
  it('shows the stdio and http entries with placeholders and the no-write note', async () => {
    const { container } = await open('Connect');
    const stdio = (await screen.findByLabelText('stdio entry JSON')) as HTMLTextAreaElement;
    const http = screen.getByLabelText('http entry JSON') as HTMLTextAreaElement;
    expect(stdio.value).toContain('serve');
    expect(http.value).toContain('Bearer <invitation>');
    expect(container.textContent).toContain('never writes');
    expect(container.textContent).toContain('.kiro/settings/');
  });

  it('copies each entry', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await open('Connect');
    await screen.findByLabelText('http entry JSON');
    fireEvent.click(screen.getByRole('button', { name: 'Copy http entry' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]![0]).toContain('127.0.0.1');
  });

  it('reports a failed copy', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    await open('Connect');
    await screen.findByLabelText('stdio entry JSON');
    fireEvent.click(screen.getByRole('button', { name: 'Copy stdio entry' }));
    await screen.findByText(/Copy failed/);
  });

  it.each([375, 1280])('has zero axe violations at %i px', async (width) => {
    setWidth(width);
    const { container } = await open('Connect');
    await screen.findByLabelText('http entry JSON');
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe('Usage view', () => {
  it('shows a counter per invitation', async () => {
    await open('Usage');
    await screen.findByText('2 of 5 calls used');
    expect(screen.getByText('study access')).toBeTruthy();
    expect(screen.getByLabelText('Calls used by study access')).toBeTruthy();
  });

  it('says so when the limit is reached', async () => {
    const api = makeFakeConsoleApi();
    api.usageRows = [{ invitationId: 'inv1', revocationId: 'r1', used: 5, maxCalls: 5 }];
    await open('Usage', api);
    await screen.findByText('Limit reached');
  });

  it('shows a fixed message when the usage store is unreadable', async () => {
    const api = makeFakeConsoleApi();
    api.usage = async () => {
      throw new ConsoleApiError(500, 'usage_unreadable');
    };
    await open('Usage', api);
    expect((await screen.findByRole('alert')).textContent).toContain('usage store could not be read');
  });

  it.each([375, 1280])('has zero axe violations at %i px', async (width) => {
    setWidth(width);
    const { container } = await open('Usage');
    await screen.findByText('2 of 5 calls used');
    expect(await axeViolations(container)).toEqual([]);
  });
});
