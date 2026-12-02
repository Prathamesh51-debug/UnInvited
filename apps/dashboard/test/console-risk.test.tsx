// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ConsoleApp } from '../src/console/ConsoleApp';
import { axeViolations, setWidth } from './console-axe';
import { makeFakeConsoleApi } from './console-fake-api';

afterEach(cleanup);

async function openRiskyTools() {
  const api = makeFakeConsoleApi();
  api.tools['crypt']!.push({
    alias: 'crypt',
    name: 'evil',
    fingerprint: 'fp-evil',
    state: 'new',
    risk: {
      highestSeverity: 'high',
      findings: [{ rule: 'instruction_phrase', severity: 'high', field: 'description', excerpt: '<b>ignore previous</b> \\u200B' }],
    },
  });
  const view = render(<ConsoleApp api={api} />);
  await screen.findByText('crypt');
  fireEvent.click(screen.getByRole('button', { name: 'Tools of crypt' }));
  await screen.findByText('Approve evil');
  return { api, ...view };
}

describe('Tools view risk findings', () => {
  it('shows severity, rule, field path, and the excerpt as plain text', async () => {
    const { container } = await openRiskyTools();
    const group = screen.getByRole('group', { name: 'Risk findings for evil' });
    expect(group.textContent).toContain('instruction_phrase');
    expect(group.textContent).toContain('description');
    expect(group.textContent).toContain('<b>ignore previous</b> \\u200B');
    expect(group.querySelector('b')).toBeNull();
    expect(container.querySelectorAll('[aria-label="Risk findings for read_file"]').length).toBe(0);
  });

  it('needs a second confirm and sends acceptRisk only after it', async () => {
    const { api } = await openRiskyTools();
    fireEvent.click(screen.getByRole('button', { name: 'Approve evil' }));
    await screen.findByRole('button', { name: 'Approve evil anyway' });
    expect(api.approvals).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Approve evil anyway' }));
    await waitFor(() => expect(api.approvals).toEqual(['fp-evil']));
    expect(api.riskAccepts).toEqual([true]);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Approve evil' })).toBeNull());
  });

  it('cancel sends nothing; a clean tool approves without acceptRisk', async () => {
    const { api } = await openRiskyTools();
    fireEvent.click(screen.getByRole('button', { name: 'Approve evil' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Approve evil anyway' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Approve fresh' }));
    await waitFor(() => expect(api.approvals).toEqual(['fp-fresh']));
    expect(api.riskAccepts).toEqual([undefined]);
  });

  it.each([375, 1280])('has zero axe violations with findings and the confirm step at %i px', async (width) => {
    setWidth(width);
    const { container } = await openRiskyTools();
    fireEvent.click(screen.getByRole('button', { name: 'Approve evil' }));
    await screen.findByRole('button', { name: 'Approve evil anyway' });
    expect(await axeViolations(container)).toEqual([]);
  });
});
