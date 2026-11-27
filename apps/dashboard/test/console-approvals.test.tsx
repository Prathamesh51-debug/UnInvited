// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PendingApprovalView } from '@uninvited/gateway/console-types';
import { afterEach, describe, expect, it } from 'vitest';
import { ApprovalsView, clampPollMs } from '../src/console/ApprovalsView';
import { ConsoleApiError } from '../src/console/consoleApi';
import { axeViolations, setWidth } from './console-axe';
import { makeFakeApprovalsApi } from './console-approvals-fake';

afterEach(cleanup);

const item = (over: Partial<PendingApprovalView> = {}): PendingApprovalView => ({
  id: 'a'.repeat(32),
  alias: 'crypt',
  tool: 'read_file',
  resource: '/case/42/notes.md',
  argNames: ['path'],
  state: 'held',
  expiresInMs: 12000,
  ...over,
});

describe('Approvals view', () => {
  it('shows tool, resource, argument names and time left, and no values without a preview', async () => {
    const api = makeFakeApprovalsApi([item()]);
    const { container } = render(<ApprovalsView api={api} />);
    await screen.findByText('crypt/read_file');
    expect(screen.getByText('/case/42/notes.md')).toBeTruthy();
    expect(screen.getByText(/path/, { selector: 'code' })).toBeTruthy();
    expect(screen.getByText(/12 s left/)).toBeTruthy();
    expect(screen.queryByText('Redacted preview')).toBeNull();
    expect(container.querySelector('[style]')).toBeNull();
  });

  it('renders the redacted preview only when present', async () => {
    const api = makeFakeApprovalsApi([item({ preview: { path: '/cas… (17 chars)' } })]);
    render(<ApprovalsView api={api} />);
    await screen.findByText('Redacted preview');
    expect(screen.getByText(/\/cas… \(17 chars\)/)).toBeTruthy();
  });

  it('allows once and moves focus to the heading', async () => {
    const api = makeFakeApprovalsApi([item()]);
    render(<ApprovalsView api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Allow once crypt/read_file' }));
    await screen.findByText('Nothing is waiting for approval.');
    expect(api.calls).toEqual([`${'a'.repeat(32)} allow`]);
    expect(screen.getByRole('status').textContent).toMatch(/Allowed crypt\/read_file once/);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Approvals' }));
  });

  it('denies', async () => {
    const api = makeFakeApprovalsApi([item()]);
    render(<ApprovalsView api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Deny crypt/read_file' }));
    await waitFor(() => expect(api.calls).toEqual([`${'a'.repeat(32)} deny`]));
    await screen.findByText(/Denied crypt\/read_file/);
  });

  it('explains conflict and not_found', async () => {
    const api = makeFakeApprovalsApi([item()]);
    render(<ApprovalsView api={api} />);
    const allow = await screen.findByRole('button', { name: 'Allow once crypt/read_file' });
    api.failNext = null;
    api.decided.add('a'.repeat(32));
    fireEvent.click(allow);
    await screen.findByText('That request was already decided.');

    cleanup();
    const api2 = makeFakeApprovalsApi([item()]);
    render(<ApprovalsView api={api2} />);
    const deny = await screen.findByRole('button', { name: 'Deny crypt/read_file' });
    api2.pending = [];
    fireEvent.click(deny);
    await screen.findByText(/already answered or it lapsed/);
  });

  it('refreshes on a timer and on refreshSignal', async () => {
    const api = makeFakeApprovalsApi([]);
    const { rerender } = render(<ApprovalsView api={api} pollMs={500} />);
    await screen.findByText('Nothing is waiting for approval.');
    api.pending = [item({ id: 'b'.repeat(32), tool: 'later' })];
    await screen.findByText('crypt/later', {}, { timeout: 3000 });
    api.pending = [...api.pending, item({ id: 'c'.repeat(32), tool: 'signal' })];
    rerender(<ApprovalsView api={api} pollMs={30000} refreshSignal={1} />);
    await screen.findByText('crypt/signal');
  });

  it('shows a fixed message when listing fails', async () => {
    const api = makeFakeApprovalsApi([]);
    api.failNext = new ConsoleApiError(500, 'internal');
    render(<ApprovalsView api={api} />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Request failed/);
  });

  it('bounds the poll interval', () => {
    expect(clampPollMs(1)).toBe(500);
    expect(clampPollMs(1e9)).toBe(30000);
    expect(clampPollMs(Number.NaN)).toBe(2000);
  });

  it.each([375, 1280])('has no axe violations at %i px', async (w) => {
    setWidth(w);
    const { container } = render(<ApprovalsView api={makeFakeApprovalsApi([item(), item({ id: 'd'.repeat(32), preview: { q: 'ab (2 chars)' }, state: 'lapsed' })])} />);
    await screen.findAllByRole('button', { name: /Allow once/ });
    expect(await axeViolations(container)).toEqual([]);
  });
});
