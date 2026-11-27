// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ApprovalRulesView, RULE_ERROR_TEXT, checkPrefix } from '../src/console/ApprovalRulesView';
import { ConsoleApiError } from '../src/console/consoleApi';
import { axeViolations, setWidth } from './console-axe';
import { makeFakeApprovalsApi } from './console-approvals-fake';

afterEach(cleanup);

const withRule = () => {
  const api = makeFakeApprovalsApi();
  api.settings = {
    rules: [{ tool: 'crypt/read_file', resourcePrefix: '/case/42/', preview: true }],
    holdMs: 15000,
    graceMs: 60000,
    maxPending: 20,
  };
  return api;
};

describe('Approval rules editor', () => {
  it('loads rules and shows window bounds', async () => {
    render(<ApprovalRulesView api={withRule()} />);
    expect(((await screen.findByLabelText(/^Tool/)) as HTMLInputElement).value).toBe('crypt/read_file');
    expect((screen.getByLabelText('Hold window (ms)') as HTMLInputElement).value).toBe('15000');
    expect(screen.getByText(/1000 to 120000 ms/)).toBeTruthy();
    expect(screen.getByText(/5000 to 300000 ms/)).toBeTruthy();
    expect(screen.getByText(/1 to 100\./)).toBeTruthy();
  });

  it('saves only on the Save button, with the edited values', async () => {
    const api = withRule();
    render(<ApprovalRulesView api={api} />);
    const hold = await screen.findByLabelText('Hold window (ms)');
    fireEvent.change(hold, { target: { value: '20000' } });
    expect(api.calls).toEqual([]);
    expect(screen.getByRole('status').textContent).toBe('Unsaved changes.');
    fireEvent.click(screen.getByRole('button', { name: 'Add a rule' }));
    fireEvent.change(screen.getAllByLabelText(/^Tool/)[1]!, { target: { value: 'mail/*' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rules' }));
    await waitFor(() => expect(api.calls).toEqual(['setSettings']));
    await screen.findByText(/Saved\./);
    expect(api.settings.holdMs).toBe(20000);
    expect(api.settings.rules).toEqual([
      { tool: 'crypt/read_file', resourcePrefix: '/case/42/', preview: true },
      { tool: 'mail/*' },
    ]);
  });

  it('removes a rule', async () => {
    const api = withRule();
    render(<ApprovalRulesView api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove rule 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save rules' }));
    await waitFor(() => expect(api.settings.rules).toEqual([]));
  });

  it('shows closed error codes inline and does not call the API', async () => {
    const api = withRule();
    render(<ApprovalRulesView api={api} />);
    fireEvent.change(await screen.findByLabelText(/^Tool/), { target: { value: 'bad tool' } });
    fireEvent.change(screen.getByLabelText(/^Resource prefix/), { target: { value: '/a/../b/' } });
    fireEvent.change(screen.getByLabelText('Decide window (ms)'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rules' }));
    await screen.findAllByText(RULE_ERROR_TEXT.tool_pattern_invalid);
    expect(screen.getAllByText(RULE_ERROR_TEXT.resource_prefix_invalid).length).toBeGreaterThan(0);
    expect(screen.getAllByText(RULE_ERROR_TEXT.number_out_of_bounds).length).toBeGreaterThan(0);
    expect(screen.getByLabelText(/^Tool/).getAttribute('aria-invalid')).toBe('true');
    expect(api.calls).toEqual([]);
    expect(document.activeElement).toBe(screen.getByRole('alert'));
  });

  it('shows a closed code the server returns', async () => {
    const api = withRule();
    render(<ApprovalRulesView api={api} />);
    await screen.findByLabelText(/^Tool/);
    api.failNext = new ConsoleApiError(400, 'unknown_key');
    fireEvent.click(screen.getByRole('button', { name: 'Save rules' }));
    await screen.findByText(RULE_ERROR_TEXT.unknown_key);
  });

  it('shows a fixed message for other server errors', async () => {
    const api = withRule();
    render(<ApprovalRulesView api={api} />);
    await screen.findByLabelText(/^Tool/);
    api.failNext = new ConsoleApiError(400, 'invalid_input');
    fireEvent.click(screen.getByRole('button', { name: 'Save rules' }));
    await screen.findByText('Check the values you entered.');
  });

  it('checks prefixes', () => {
    expect(checkPrefix('')).toBeNull();
    expect(checkPrefix('/case/42/')).toBeNull();
    expect(checkPrefix('case/')).toBe('resource_prefix_invalid');
    expect(checkPrefix('/case')).toBe('resource_prefix_invalid');
    expect(checkPrefix('/a/%2e%2e/')).toBe('resource_prefix_invalid');
    expect(checkPrefix('/a\0/')).toBe('nul_character');
  });

  it.each([375, 1280])('has no axe violations at %i px, including with errors', async (w) => {
    setWidth(w);
    const { container } = render(<ApprovalRulesView api={withRule()} />);
    const tool = await screen.findByLabelText(/^Tool/);
    expect(await axeViolations(container)).toEqual([]);
    expect(container.querySelector('[style]')).toBeNull();
    fireEvent.change(tool, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rules' }));
    await screen.findAllByText(RULE_ERROR_TEXT.tool_pattern_invalid);
    expect(await axeViolations(container)).toEqual([]);
  });
});
