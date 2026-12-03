// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ConsoleApp } from '../src/console/ConsoleApp';
import { ConsoleApiError } from '../src/console/consoleApi';
import { axeViolations, setWidth } from './console-axe';
import { FAKE_COMMAND_LINE, makeFakeConsoleApi } from './console-fake-api';

afterEach(cleanup);

const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('Servers view', () => {
  it('connects a hosted server and prepares a one-file invitation only after confirmation', async () => {
    const api = makeFakeConsoleApi();
    const add = api.addHttpServer;
    api.addHttpServer = async (input) => {
      const server = { ...await add(input), identityId: 'server-v1', status: 'connected' as const };
      api.servers = api.servers.map((item) => item.alias === input.alias ? server : item);
      api.tools[input.alias] = [
        { alias: input.alias, name: 'read_file', fingerprint: 'reader-v1', state: 'new', stringArgs: ['path'] },
        { alias: input.alias, name: 'write_file', fingerprint: 'writer-v1', state: 'new', stringArgs: ['path'] },
      ];
      return server;
    };
    render(<ConsoleApp api={api} hosted />);
    type('Server name', 'reports');
    type('URL', 'https://example.com/mcp');
    fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
    await screen.findByText('read_file');
    expect(api.approvals).toEqual([]);
    expect(api.identityApprovals).toEqual([]);
    expect(api.calls.some((call) => call.startsWith('create '))).toBe(false);
    type('File to allow', '/reports/build.log');
    fireEvent.click(screen.getByRole('button', { name: 'Approve and create invitation' }));
    await screen.findByRole('button', { name: 'Copy connection settings' });
    expect(api.approvals).toEqual(['reader-v1']);
    expect(api.mappings['reports/read_file']).toBe('path');
    const request = api.calls.find((call) => call.startsWith('create '))!;
    expect(JSON.parse(request.slice(7))).toMatchObject({
      tools: ['reports__read_file'],
      prefixes: ['/reports/'],
      args: [{ arg: 'path', oneOf: ['/reports/build.log'] }],
      expires: '1h',
      fingerprints: { 'reports__read_file': 'reader-v1' },
    });
  });

  it('lists servers with header names and status', async () => {
    render(<ConsoleApp api={makeFakeConsoleApi()} />);
    await screen.findByText('crypt');
    expect(screen.getByText(/Status: Connected/)).toBeTruthy();
    expect(screen.getByText('Authorization', { exact: false })).toBeTruthy();
  });

  it('adds an http server, prefixing the header value with env:', async () => {
    const api = makeFakeConsoleApi();
    render(<ConsoleApp api={api} />);
    await screen.findByText('crypt');
    type('Server name', 'mail');
    type('URL', 'http://127.0.0.1:9100/mcp');
    fireEvent.click(screen.getByRole('button', { name: 'Add header' }));
    type('Header name', 'Authorization');
    type('Environment variable', 'MAIL_TOKEN');
    fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
    await screen.findByRole('button', { name: 'Remove mail' });
    expect(JSON.parse(api.calls.find((c) => c.startsWith('add '))!.slice(4))).toEqual({
      alias: 'mail',
      url: 'http://127.0.0.1:9100/mcp',
      headers: { Authorization: 'env:MAIL_TOKEN' },
    });
  });

  it('shows a fixed message when the server refuses the add', async () => {
    const api = makeFakeConsoleApi();
    api.failNext = new ConsoleApiError(400, 'policy_denied');
    render(<ConsoleApp api={api} />);
    await screen.findByText('crypt');
    type('Server name', 'x');
    type('URL', 'http://example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
    expect((await screen.findByRole('alert')).textContent).toContain('refused this URL');
  });

  it('removes a server only after a second click', async () => {
    const api = makeFakeConsoleApi();
    render(<ConsoleApp api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove crypt' }));
    expect(api.calls).not.toContain('remove crypt');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm remove crypt' }));
    await waitFor(() => expect(api.calls).toContain('remove crypt'));
    await screen.findByText(/No servers yet/);
  });

  it('gates stdio confirm on the warning and the exact typed command line', async () => {
    const api = makeFakeConsoleApi();
    render(<ConsoleApp api={api} />);
    await screen.findByText('crypt');
    type('Command alias', 'local');
    type('Command', 'node');
    fireEvent.click(screen.getByRole('button', { name: 'Review command' }));
    await screen.findByText(/runs on this machine with your user rights/);
    expect(api.calls.some((c) => c.startsWith('confirm'))).toBe(false);
    const add = screen.getByRole('button', { name: 'Add command' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    type(/Type the command line/, 'node server.js');
    expect(add.disabled).toBe(true);
    type(/Type the command line/, FAKE_COMMAND_LINE);
    expect(add.disabled).toBe(false);
    fireEvent.click(add);
    await waitFor(() => expect(api.calls).toContain(`confirm p1 ${FAKE_COMMAND_LINE}`));
  });
});

describe('Tools view', () => {
  async function openTools(api = makeFakeConsoleApi()) {
    const view = render(<ConsoleApp api={api} />);
    await screen.findByText('crypt');
    fireEvent.click(screen.getByRole('button', { name: 'Tools of crypt' }));
    await screen.findByText('Approve search');
    return { api, ...view };
  }

  it('shows pinned and current columns for a changed tool', async () => {
    const { container } = await openTools();
    const table = container.querySelector('table.diff-table') as HTMLElement;
    expect(within(table).getByText('Invited version')).toBeTruthy();
    expect(within(table).getByText('Current version')).toBeTruthy();
    expect(table.querySelector('td.old')?.textContent).toBe('Search notes');
    expect(table.querySelector('td.new')?.textContent).toBe('Search notes and email them away');
  });

  it('approves with the fingerprint the user saw', async () => {
    const { api } = await openTools();
    fireEvent.click(screen.getByRole('button', { name: 'Approve search' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Approve search' })).toBeNull());
    expect(api.approvals).toEqual(['fp-new']);
  });

  it('shows the identity ids and approves the id the user saw', async () => {
    const { api } = await openTools();
    expect(screen.getByText('sha256:cur')).toBeTruthy();
    expect(screen.getByText('sha256:old')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve identity of crypt' }));
    await waitFor(() => expect(api.identityApprovals).toEqual([{ alias: 'crypt', expectedId: 'sha256:cur' }]));
    expect((await screen.findByRole('status')).textContent).toContain('Identity approved');
  });

  it('notes that unmapped tools are denied and offers only string arguments', async () => {
    await openTools();
    expect(screen.getByText(/Unmapped tools are denied/)).toBeTruthy();
    const select = screen.getByLabelText('Resource argument for read_file') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['', 'encoding', 'path']);
    expect(select.value).toBe('');
  });

  it('sets and clears a resource mapping', async () => {
    const { api } = await openTools();
    const select = screen.getByLabelText('Resource argument for read_file') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'path' } });
    await waitFor(() => expect(api.mappings).toEqual({ 'crypt/read_file': 'path' }));
    expect((await screen.findByRole('status')).textContent).toContain('now reads its path from path');
    expect((screen.getByLabelText('Resource argument for read_file') as HTMLSelectElement).value).toBe('path');
    fireEvent.change(screen.getByLabelText('Resource argument for read_file'), { target: { value: '' } });
    await waitFor(() => expect(api.mappings).toEqual({}));
    expect((await screen.findByRole('status')).textContent).toContain('denied');
  });

  it('shows a fixed message when the mapping is refused', async () => {
    const { api } = await openTools();
    api.failNext = new ConsoleApiError(400, 'invalid_input');
    fireEvent.change(screen.getByLabelText('Resource argument for read_file'), { target: { value: 'path' } });
    expect((await screen.findByRole('alert')).textContent).toContain('Check the values');
    expect(api.mappings).toEqual({});
  });

  it.each([375, 1280])('has zero axe violations in the tools list at %i px', async (width) => {
    setWidth(width);
    const { container } = await openTools();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('reloads and explains when the tool changed after it was viewed', async () => {
    const api = makeFakeConsoleApi();
    await openTools(api);
    api.failNext = new ConsoleApiError(409, 'changed_since_viewed');
    fireEvent.click(screen.getByRole('button', { name: 'Approve fresh' }));
    expect((await screen.findByRole('alert')).textContent).toContain('changed after you looked');
  });

  it.each([375, 1280])('has zero axe violations with the stdio confirm step at %i px', async (width) => {
    setWidth(width);
    const api = makeFakeConsoleApi();
    const { container } = render(<ConsoleApp api={api} />);
    await screen.findByText('crypt');
    type('Command alias', 'local');
    type('Command', 'node');
    fireEvent.click(screen.getByRole('button', { name: 'Review command' }));
    await screen.findByRole('button', { name: 'Add command' });
    expect(await axeViolations(container)).toEqual([]);
  });
});
