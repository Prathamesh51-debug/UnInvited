// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { FIXTURES, SCENARIO_NAMES, traceEvents } from './events';
import { makeFakeApi } from './fake-api';

afterEach(cleanup);

async function mountWithTrace(name: (typeof SCENARIO_NAMES)[number]) {
  const api = makeFakeApi();
  const view = render(<App api={api} />);
  await screen.findByRole('button', { name: 'Legit delegation' });
  await waitFor(() => expect(api.created).toBe(1));
  act(() => {
    for (const e of traceEvents(FIXTURES[name])) api.emit(e);
  });
  return { api, container: view.container };
}

// color-contrast needs layout, which jsdom does not do; theme.test.ts checks the token pairs.
const AXE_OPTIONS: axe.RunOptions = { rules: { 'color-contrast': { enabled: false } } };

function describeViolations(violations: axe.Result[]): string[] {
  return violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(' ')} ${n.html}`));
}

// Controls the Tab key reaches: buttons, disclosure summaries, and focusable regions.
const FOCUSABLE = 'button, summary, [tabindex="0"]';

describe('accessibility (axe in jsdom)', () => {
  it.each(SCENARIO_NAMES)('has zero axe violations after the %s trace', async (name) => {
    const { container } = await mountWithTrace(name);
    const result = await axe.run(container, AXE_OPTIONS);
    expect(describeViolations(result.violations)).toEqual([]);
    // Guard against a vacuous pass: axe must have evaluated the page's controls and ARIA.
    expect(result.passes.map((p) => p.id)).toEqual(expect.arrayContaining(['button-name', 'summary-name', 'aria-allowed-role']));
  });
});

describe('keyboard', () => {
  it.each(SCENARIO_NAMES)('focuses every button and region in DOM order after the %s trace', async (name) => {
    const { container } = await mountWithTrace(name);
    expect(container.querySelector('[tabindex]:not([tabindex="0"]):not([tabindex="-1"])')).toBeNull();
    const controls = [...container.querySelectorAll<HTMLElement>(FOCUSABLE)];
    expect(controls.filter((el) => el.matches('button')).length).toBeGreaterThanOrEqual(3);
    expect(controls.filter((el) => el.matches('[tabindex="0"]')).length).toBeGreaterThanOrEqual(1);
    for (const el of controls) {
      expect(el.getAttribute('tabindex'), el.outerHTML.slice(0, 80)).not.toBe('-1');
      expect((el as HTMLButtonElement).disabled ?? false, el.outerHTML.slice(0, 80)).toBe(false);
      el.focus();
      expect(document.activeElement, el.outerHTML.slice(0, 80)).toBe(el);
    }
  });

  it('disables only the scenario buttons while a run is pending', async () => {
    const api = makeFakeApi();
    let release!: () => void;
    api.runGate = new Promise((r) => (release = r));
    const { container } = render(<App api={api} />);
    const button = await screen.findByRole('button', { name: 'Legit delegation' });
    await waitFor(() => expect(api.created).toBe(1));
    fireEvent.click(button);
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(true));
    const disabled = [...container.querySelectorAll<HTMLButtonElement>('button:disabled')];
    expect(disabled.every((b) => b.closest('.btns') !== null)).toBe(true);
    const reset = screen.getByRole('button', { name: 'Reset' });
    reset.focus();
    expect(document.activeElement).toBe(reset);
    await act(async () => release());
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  });
});
