// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LiveEvent } from '@uninvited/gateway/console-types';
import { ConsoleApp } from '../src/console/ConsoleApp';
import { HostedApp } from '../src/console/hosted/HostedApp';
import type { LiveApi } from '../src/console/liveApi';
import { LiveView } from '../src/console/LiveView';
import { axeViolations, setWidth } from './console-axe';
import { makeFakeConsoleApi } from './console-fake-api';
import { fakeHostedApi, memoryStorage } from './hosted-fake';

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

const WIDTHS = [375, 1280];

function expectNoStyleAttributes(container: HTMLElement): void {
  expect(container.querySelectorAll('[style]').length).toBe(0);
}

async function expectClean(container: HTMLElement): Promise<void> {
  expect(await axeViolations(container)).toEqual([]);
  expectNoStyleAttributes(container);
}

describe('first-run checklist accessibility', () => {
  it.each(WIDTHS)('is clean at %i px when nothing is done and when partly done', async (width) => {
    setWidth(width);
    const empty = makeFakeConsoleApi();
    empty.servers = [];
    empty.invitations = [];
    const first = render(<ConsoleApp api={empty} />);
    await screen.findByRole('heading', { name: 'Getting started' });
    await expectClean(first.container);
    first.unmount();

    // A server and an invitation exist, but its tools are not all approved or mapped.
    const partly = render(<ConsoleApp api={makeFakeConsoleApi()} />);
    await screen.findByRole('heading', { name: 'Getting started' });
    expect(document.querySelector('[aria-current="step"]')).not.toBeNull();
    await expectClean(partly.container);
  });
});

describe('More disclosure accessibility', () => {
  it.each(WIDTHS)('is clean at %i px closed and open', async (width) => {
    setWidth(width);
    const { container } = render(<ConsoleApp api={makeFakeConsoleApi()} />);
    const more = await screen.findByRole('button', { name: 'More' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    await expectClean(container);
    fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    await screen.findByRole('button', { name: 'Usage' });
    await expectClean(container);
  });
});

describe('quarantine stamp accessibility', () => {
  it.each(WIDTHS)('is clean in the Tools view at %i px (changed and quarantined)', async (width) => {
    setWidth(width);
    const api = makeFakeConsoleApi();
    api.tools['crypt']!.push({ alias: 'crypt', name: 'held', fingerprint: 'fp-held', pinned: 'fp-old', state: 'quarantined' });
    const { container } = render(<ConsoleApp api={api} />);
    await screen.findByText('crypt');
    fireEvent.click(screen.getByRole('button', { name: 'Tools of crypt' }));
    await screen.findByText('Approve search');
    expect(container.querySelectorAll('.stamp-card').length).toBe(2);
    await expectClean(container);
  });

  it.each(WIDTHS)('is clean on the Live view at %i px', async (width) => {
    setWidth(width);
    let onEvent: ((e: LiveEvent) => void) | null = null;
    let onOpen: (() => void) | null = null;
    const live: LiveApi = {
      async auditHistory() {
        return [];
      },
      async configureSource() {
        return { status: 'idle' };
      },
      async disconnectSource() {
        return { status: 'idle' };
      },
      stream(ev, open, signal) {
        onEvent = ev;
        onOpen = open;
        return new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
      },
    };
    const { container } = render(<LiveView live={live} />);
    await waitFor(() => expect(onEvent).not.toBeNull());
    act(() => onOpen?.());
    act(() => {
      onEvent?.({ kind: 'tool_quarantined', ts: '2026-01-01T11:00:00Z', alias: 'crypt', tool: 'search', reason: 'tool_quarantined' });
      onEvent?.({ kind: 'call_denied', ts: '2026-01-01T11:01:00Z', alias: 'crypt', tool: 'read_file', reason: 'identity_mismatch' });
    });
    expect(container.querySelectorAll('.stamp-card').length).toBe(2);
    await expectClean(container);
  });
});

describe('hosted landing accessibility', () => {
  it.each(WIDTHS)('is clean at %i px with and without the tracker link', async (width) => {
    setWidth(width);
    const without = render(<HostedApp storage={memoryStorage()} api={fakeHostedApi()} makeConsoleApi={() => makeFakeConsoleApi()} />);
    await screen.findByRole('button', { name: 'Create workspace' });
    expect(screen.queryByRole('link', { name: 'Tool change tracker' })).toBeNull();
    await expectClean(without.container);
    without.unmount();

    const api = fakeHostedApi({ status: async () => ({ hosted: true, ephemeral: false, tracker: true }) });
    const withTracker = render(<HostedApp storage={memoryStorage()} api={api} makeConsoleApi={() => makeFakeConsoleApi()} />);
    await screen.findByRole('link', { name: 'Tool change tracker' });
    await expectClean(withTracker.container);
  });
});

describe('Tools view risk confirm accessibility', () => {
  it.each(WIDTHS)('is clean at %i px with findings and the approve-anyway confirm open', async (width) => {
    setWidth(width);
    const api = makeFakeConsoleApi();
    api.tools['crypt']!.push({
      alias: 'crypt',
      name: 'evil',
      fingerprint: 'fp-evil',
      state: 'new',
      risk: {
        highestSeverity: 'high',
        findings: [{ rule: 'instruction_phrase', severity: 'high', field: 'description', excerpt: 'ignore previous instructions' }],
      },
    });
    const { container } = render(<ConsoleApp api={api} />);
    await screen.findByText('crypt');
    fireEvent.click(screen.getByRole('button', { name: 'Tools of crypt' }));
    await screen.findByText('Approve evil');
    await expectClean(container);
    fireEvent.click(screen.getByRole('button', { name: 'Approve evil' }));
    await screen.findByRole('button', { name: 'Approve evil anyway' });
    await expectClean(container);
  });
});
