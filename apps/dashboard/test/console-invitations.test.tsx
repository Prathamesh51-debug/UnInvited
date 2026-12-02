// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsoleApp } from '../src/console/ConsoleApp';
import { ConsoleApiError } from '../src/console/consoleApi';
import { axeViolations, setWidth } from './console-axe';
import { FAKE_TOKEN, makeFakeConsoleApi } from './console-fake-api';
import { openMoreTab } from './console-more';

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

async function openInvitations(api = makeFakeConsoleApi()) {
  const view = render(<ConsoleApp api={api} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Invitations' }));
  await screen.findByRole('heading', { name: 'study access' });
  return { api, ...view };
}

async function createOne(keep = false) {
  const ctx = await openInvitations();
  type('Label', 'reader');
  type(/^Tools, one per line/, 'crypt/read_file');
  type(/^Path prefixes/, '/case/42');
  if (keep) fireEvent.click(screen.getByLabelText(/^Keep this token \(saves a copy on this machine so/));
  fireEvent.click(screen.getByRole('button', { name: 'Create invitation' }));
  await screen.findByRole('dialog');
  return ctx;
}

const tokenOnPage = (container: HTMLElement) =>
  container.textContent!.includes(FAKE_TOKEN) ||
  [...container.querySelectorAll('textarea,input')].some((e) => (e as HTMLInputElement).value.includes(FAKE_TOKEN));

describe('Invitations view', () => {
  it('lists invitations with status and revokes only after a second click', async () => {
    const { api } = await openInvitations();
    expect(screen.getByText(/Status: Active/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke study access' }));
    expect(api.calls).not.toContain('revoke inv1');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke study access' }));
    await waitFor(() => expect(api.calls).toContain('revoke inv1'));
    await screen.findByText(/Status: Revoked/);
  });

  it('shows the token once with a warning, and keep-token is an unchecked opt-in', async () => {
    const { api } = await openInvitations();
    const keep = screen.getByLabelText(/^Keep this token \(saves a copy on this machine so/) as HTMLInputElement;
    expect(keep.checked).toBe(false);
    type('Label', 'reader');
    type(/^Tools, one per line/, 'crypt/read_file');
    fireEvent.click(screen.getByRole('button', { name: 'Create invitation' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('only time the invitation text is shown');
    expect((screen.getByLabelText('Invitation text') as HTMLTextAreaElement).value).toBe(FAKE_TOKEN);
    expect(JSON.parse(api.calls.find((c) => c.startsWith('create '))!.slice(7)).keepToken).toBeUndefined();
  });

  it('copies the token and reports it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await createOne();
    fireEvent.click(screen.getByRole('button', { name: 'Copy invitation' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(FAKE_TOKEN));
    await waitFor(() => expect(screen.getAllByRole('status').some((s) => s.textContent === 'Copied.')).toBe(true));
  });

  it('never writes the token to sessionStorage or localStorage', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    await createOne();
    for (const call of setItem.mock.calls) expect(String(call[1])).not.toContain(FAKE_TOKEN);
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(FAKE_TOKEN);
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(FAKE_TOKEN);
  });

  it('sends keepToken only when the box is checked', async () => {
    const { api } = await createOne(true);
    expect(JSON.parse(api.calls.find((c) => c.startsWith('create '))!.slice(7)).keepToken).toBe(true);
  });

  it('removes the token from the page when the dialog closes', async () => {
    const { container } = await createOne();
    expect(tokenOnPage(container)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close and forget the invitation' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(tokenOnPage(container)).toBe(false);
  });

  it('closes the dialog on Escape', async () => {
    const { container } = await createOne();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(tokenOnPage(container)).toBe(false);
  });

  it('drops the token when the user leaves the view', async () => {
    const { container } = await createOne();
    await openMoreTab('Usage');
    await screen.findByText(/calls used/);
    fireEvent.click(screen.getByRole('button', { name: 'Invitations' }));
    await screen.findByRole('heading', { name: 'study access' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(tokenOnPage(container)).toBe(false);
  });

  it('fills the token into the connect entries in memory only', async () => {
    const { container } = await createOne();
    fireEvent.click(await screen.findByText('Connect entries with this invitation filled in'));
    const http = (await screen.findByLabelText('http entry JSON')) as HTMLTextAreaElement;
    expect(http.value).toContain(`Bearer ${FAKE_TOKEN}`);
    expect(http.value).not.toContain('<invitation>');
    fireEvent.click(screen.getByRole('button', { name: 'Close and forget the invitation' }));
    expect(tokenOnPage(container)).toBe(false);
  });

  it('asks for the parent text when it was not kept, then narrows', async () => {
    const { api, container } = await openInvitations();
    fireEvent.change(screen.getByLabelText('Parent invitation'), { target: { value: 'inv1' } });
    type(/^Parent invitation text/, 'parent-secret');
    type('Label for the narrowed invitation', 'child');
    fireEvent.click(screen.getByRole('button', { name: 'Narrow invitation' }));
    await screen.findByRole('dialog');
    const sent = JSON.parse(api.calls.find((c) => c.startsWith('narrow '))!.slice(7));
    expect(sent).toMatchObject({ parentId: 'inv1', token: 'parent-secret', label: 'child' });
    expect(container.textContent).not.toContain('parent-secret');
  });

  it('shows a fixed message for a rejected invitation', async () => {
    const api = makeFakeConsoleApi();
    api.failNext = new ConsoleApiError(400, 'expiry_invalid');
    await openInvitations(api);
    type('Label', 'x');
    fireEvent.click(screen.getByRole('button', { name: 'Create invitation' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Check the expiry');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('has no style attributes', async () => {
    const { container } = await createOne();
    expect(container.querySelector('[style]')).toBeNull();
  });

  it.each([375, 1280])('has zero axe violations at %i px (list, dialog)', async (width) => {
    setWidth(width);
    const { container } = await openInvitations();
    expect(await axeViolations(container)).toEqual([]);
    type('Label', 'reader');
    fireEvent.click(screen.getByRole('button', { name: 'Create invitation' }));
    await screen.findByRole('dialog');
    fireEvent.click(await screen.findByText('Connect entries with this invitation filled in'));
    await screen.findByLabelText('http entry JSON');
    expect(await axeViolations(container)).toEqual([]);
  });
});
