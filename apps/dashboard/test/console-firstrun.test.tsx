// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LiveEvent } from '@uninvited/gateway/console-types';
import { ConsoleApp } from '../src/console/ConsoleApp';
import { FirstRunChecklist, type ChecklistStorage } from '../src/console/FirstRunChecklist';
import { LiveView } from '../src/console/LiveView';
import type { LiveApi } from '../src/console/liveApi';
import { QuarantineStamp, isStampedEvent } from '../src/console/QuarantineStamp';
import { makeFakeConsoleApi, FAKE_TOKEN, type FakeConsoleApi } from './console-fake-api';
import { openMoreTab } from './console-more';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

const KEY = 'uninvited.console.firstrun.v1.';

function memoryStorage(seed: Record<string, string> = {}): ChecklistStorage & { map: Map<string, string> } {
  const map = new Map<string, string>(Object.entries(seed));
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
}

/** Everything the fake needs for steps 1 to 4 to be done. */
function completeSteps(api: FakeConsoleApi): void {
  api.tools['crypt'] = (api.tools['crypt'] ?? []).map((t) => ({ ...t, state: 'approved' as const }));
  api.mappings['crypt/read_file'] = 'path';
}

const stepItems = () => [...document.querySelectorAll<HTMLElement>('.checklist-steps > li')];

/** Waits until the checklist has read its progress, then lets pending state updates settle. */
async function settle(api: FakeConsoleApi): Promise<void> {
  const spy = vi.spyOn(api, 'listInvitations');
  await waitFor(() => expect(spy).toHaveBeenCalled());
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
}

describe('first-run checklist', () => {
  it('links hosted workspaces to the dedicated setup guide even after a prior dismissal', async () => {
    window.localStorage.setItem(KEY + 'w', JSON.stringify({ dismissed: true, copied: false }));
    render(<ConsoleApp api={makeFakeConsoleApi()} hosted />);
    await screen.findByRole('button', { name: 'Tools of crypt' });
    expect(screen.getByRole('link', { name: 'Setup Guide' }).getAttribute('href')).toBe('/setup-guide.html');
    expect(screen.getByRole('link', { name: 'Back to home' }).getAttribute('href')).toBe('/watch');
  });

  it('opens invitation review directly for an existing server', async () => {
    const previous = window.location.href;
    window.history.replaceState(null, '', '/connect?setup=invitation');
    try {
      render(<ConsoleApp api={makeFakeConsoleApi()} hosted />);
      expect(await screen.findByRole('heading', { name: 'Review invitation' })).toBeTruthy();
    } finally {
      window.history.replaceState(null, '', previous);
    }
  });

  it('derives step progress from API state and marks the first open step as current', async () => {
    // Fake state: a server and an invitation exist; tools are not all approved; nothing is mapped; nothing copied.
    render(<FirstRunChecklist api={makeFakeConsoleApi()} hosted={false} refreshKey="servers" copySignal={0} storage={memoryStorage()} />);
    await screen.findByRole('heading', { name: 'Getting started' });
    const items = stepItems();
    expect(items).toHaveLength(5);
    expect(items.map((li) => li.className)).toEqual(['step done', 'step', 'step', 'step done', 'step']);
    expect(items[0]!.textContent).toContain('(done)');
    expect(items[1]!.textContent).toContain('(to do)');
    const current = items.filter((li) => li.getAttribute('aria-current') === 'step');
    expect(current).toEqual([items[1]]);
    expect(current[0]!.textContent).toContain('Approve its identity and tools');
  });

  it('moves aria-current forward as steps complete', async () => {
    const api = makeFakeConsoleApi();
    completeSteps(api);
    render(<FirstRunChecklist api={api} hosted={false} refreshKey="servers" copySignal={0} storage={memoryStorage()} />);
    await screen.findByRole('heading', { name: 'Getting started' });
    const items = stepItems();
    expect(items.map((li) => li.className)).toEqual(['step done', 'step done', 'step done', 'step done', 'step']);
    expect(items.filter((li) => li.getAttribute('aria-current') === 'step')).toEqual([items[4]]);
  });

  it('leaves the server steps open when the API fails', async () => {
    const api = makeFakeConsoleApi();
    api.listServers = async () => {
      throw new Error('down');
    };
    render(<FirstRunChecklist api={api} hosted={false} refreshKey="servers" copySignal={0} storage={memoryStorage()} />);
    await screen.findByRole('heading', { name: 'Getting started' });
    expect(stepItems()[0]!.getAttribute('aria-current')).toBe('step');
  });

  it('flips the copy step after a Kiro entry is copied, and remembers it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const api = makeFakeConsoleApi();
    completeSteps(api);
    render(<ConsoleApp api={api} />);
    await screen.findByRole('heading', { name: 'Getting started' });
    expect(stepItems()[4]!.className).toBe('step');
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy http entry' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Getting started' })).toBeNull());
    // Every step is done now, so the checklist is gone and the flag is stored.
    expect(JSON.parse(window.localStorage.getItem(`${KEY}w`) ?? 'null')).toEqual({ dismissed: false, copied: true });
  });

  it('shows the copy step as done when the stored flag says so, while an earlier step is still open', async () => {
    const storage = memoryStorage({ [`${KEY}w`]: JSON.stringify({ dismissed: false, copied: true }) });
    render(<FirstRunChecklist api={makeFakeConsoleApi()} hosted={false} refreshKey="servers" copySignal={0} storage={storage} />);
    await screen.findByRole('heading', { name: 'Getting started' });
    expect(stepItems()[4]!.className).toBe('step done');
  });

  it('hides itself when every step is complete', async () => {
    const api = makeFakeConsoleApi();
    completeSteps(api);
    const storage = memoryStorage({ [`${KEY}w`]: JSON.stringify({ dismissed: false, copied: true }) });
    const { container } = render(<FirstRunChecklist api={api} hosted={false} refreshKey="servers" copySignal={0} storage={storage} />);
    await settle(api);
    expect(container.textContent).toBe('');
  });

  it('dismiss hides it, persists per workspace, and stores only two booleans', async () => {
    const storage = memoryStorage();
    const first = render(<FirstRunChecklist api={makeFakeConsoleApi()} hosted={false} refreshKey="servers" copySignal={0} storage={storage} />);
    await screen.findByRole('heading', { name: 'Getting started' });
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss checklist' }));
    expect(screen.queryByRole('heading', { name: 'Getting started' })).toBeNull();
    expect([...storage.map.keys()]).toEqual([`${KEY}w`]);
    expect(JSON.parse(storage.map.get(`${KEY}w`)!)).toEqual({ dismissed: true, copied: false });
    for (const value of storage.map.values()) {
      expect(value).not.toContain(FAKE_TOKEN);
      expect(Object.keys(JSON.parse(value) as object).sort()).toEqual(['copied', 'dismissed']);
    }
    first.unmount();

    // Same workspace, new mount: still dismissed.
    const sameApi = makeFakeConsoleApi();
    const same = render(<FirstRunChecklist api={sameApi} hosted={false} refreshKey="servers" copySignal={0} storage={storage} />);
    await settle(sameApi);
    expect(same.queryByRole('heading', { name: 'Getting started' })).toBeNull();
    fireEvent.click(same.getByRole('button', { name: 'Show setup guide' }));
    expect(same.getByRole('heading', { name: 'Getting started' })).toBeTruthy();
    fireEvent.click(same.getByRole('button', { name: 'Dismiss checklist' }));
    same.unmount();

    // Another workspace is not affected.
    const otherApi = { ...makeFakeConsoleApi(), info: async () => ({ id: 'other', kind: 'local' as const, label: 'x', authority: 'ed25519/00' }) };
    render(<FirstRunChecklist api={otherApi} hosted={false} refreshKey="servers" copySignal={0} storage={storage} />);
    await screen.findByRole('heading', { name: 'Getting started' });
  });

  it('still works when storage is unavailable', async () => {
    render(<FirstRunChecklist api={makeFakeConsoleApi()} hosted={false} refreshKey="servers" copySignal={0} storage={null} />);
    await screen.findByRole('heading', { name: 'Getting started' });
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss checklist' }));
    expect(screen.queryByRole('heading', { name: 'Getting started' })).toBeNull();
  });
});

describe('More disclosure', () => {
  const live = { stream: () => new Promise<void>(() => undefined) } as unknown as LiveApi;
  const moreButton = () => screen.getByRole('button', { name: 'More' });

  it('keeps Servers and Tools outside, and the four advanced tabs inside More', async () => {
    render(<ConsoleApp api={makeFakeConsoleApi()} live={live} approvals={{} as never} />);
    const region = document.getElementById('more-views')!;
    expect(region.getAttribute('hidden')).not.toBeNull();
    expect(moreButton().getAttribute('aria-controls')).toBe('more-views');
    expect(within(region).getAllByRole('button', { hidden: true }).map((b) => b.textContent)).toEqual(['Approvals', 'Webhooks', 'Usage', 'Live']);
    expect(within(region).queryByRole('button', { name: 'Servers', hidden: true })).toBeNull();
    expect(within(region).queryByRole('button', { name: 'Tools', hidden: true })).toBeNull();
  });

  it('toggles aria-expanded and the hidden region on click', () => {
    render(<ConsoleApp api={makeFakeConsoleApi()} live={live} />);
    const more = moreButton();
    const region = document.getElementById('more-views')!;
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(region.hasAttribute('hidden')).toBe(false);
    fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(region.hasAttribute('hidden')).toBe(true);
  });

  it('is a native, focusable button, so Enter and Space activate it', () => {
    // jsdom does not turn Enter or Space into a click, so assert the property browsers rely on:
    // a real <button type="button"> that is not disabled and not removed from the tab order.
    render(<ConsoleApp api={makeFakeConsoleApi()} live={live} />);
    const more = moreButton();
    expect(more.tagName).toBe('BUTTON');
    expect(more.getAttribute('type')).toBe('button');
    expect(more.hasAttribute('disabled')).toBe(false);
    expect(more.getAttribute('tabindex')).toBeNull();
    more.focus();
    expect(document.activeElement).toBe(more);
    // The keys leave the state alone when the page does not turn them into a click.
    fireEvent.keyDown(more, { key: 'Enter' });
    fireEvent.keyDown(more, { key: ' ' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
  });

  it('stays open while a More view is the active one', async () => {
    render(<ConsoleApp api={makeFakeConsoleApi()} live={live} />);
    await openMoreTab('Usage');
    const more = moreButton();
    expect(screen.getByRole('button', { name: 'Usage' }).getAttribute('aria-current')).toBe('page');
    expect(more.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById('more-views')!.hasAttribute('hidden')).toBe(false);
    // Leaving for a primary view lets it collapse again (it was opened only by the active view).
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    expect(more.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('quarantine stamp', () => {
  it.each([
    ['identity_mismatch', 'The server is not the one you approved.'],
    ['tool_changed', 'The tool changed since you approved it.'],
    ['tool_quarantined', 'The tool is quarantined until you approve it again.'],
  ])('shows the stamp text and accessible name for %s', (code, sentence) => {
    render(<QuarantineStamp alias="crypt" tool="search" reason={code} />);
    const group = screen.getByRole('group');
    expect(group.getAttribute('aria-label')).toBe(`Not who you invited: crypt / search. ${sentence}`);
    expect(within(group).getByText('Not who you invited')).toBeTruthy();
    expect(within(group).getByText(sentence)).toBeTruthy();
    expect(within(group).getByText(code)).toBeTruthy();
  });

  it('uses the first known code from a joined reason string and a generic sentence otherwise', () => {
    const first = render(<QuarantineStamp reason="authority_denied, tool_changed" />);
    expect(screen.getByRole('group').getAttribute('aria-label')).toBe('Not who you invited. The tool changed since you approved it.');
    first.unmount();
    render(<QuarantineStamp tool="x" reason="something_else" />);
    expect(screen.getByRole('group').getAttribute('aria-label')).toBe('Not who you invited: x. The tool does not match what you approved.');
    expect(screen.queryByText(/Reason code/)).toBeNull();
  });

  it('stamps only quarantine events and the three identity reasons', () => {
    expect(isStampedEvent('tool_quarantined', undefined)).toBe(true);
    for (const r of ['identity_mismatch', 'tool_changed', 'tool_quarantined']) expect(isStampedEvent('call_denied', r)).toBe(true);
    expect(isStampedEvent('call_denied', 'tool_unmapped')).toBe(false);
    expect(isStampedEvent('call_denied', undefined)).toBe(false);
    expect(isStampedEvent('call_allowed', 'tool_changed')).toBe(false);
  });

  it('appears in Tools for changed and quarantined tools only', async () => {
    const api = makeFakeConsoleApi();
    api.tools['crypt'] = [
      ...(api.tools['crypt'] ?? []),
      { alias: 'crypt', name: 'quar', fingerprint: 'fp-q', pinned: 'fp-p', state: 'quarantined' },
    ];
    render(<ConsoleApp api={api} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    await screen.findByText('Approve search');
    const names = screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'));
    expect(names).toEqual([
      'Not who you invited: crypt / search. The tool changed since you approved it.',
      'Not who you invited: crypt / quar. The tool is quarantined until you approve it again.',
    ]);
  });

  describe('in the Live view', () => {
    function fakeLive() {
      let onEvent: (e: LiveEvent) => void = () => undefined;
      const api: LiveApi = {
        async auditHistory() {
          return [];
        },
        async configureSource() {
          return { status: 'connected' };
        },
        async disconnectSource() {
          return { status: 'idle' };
        },
        stream(ev, open, signal) {
          onEvent = ev;
          open();
          return new Promise<void>((res) => signal.addEventListener('abort', () => res()));
        },
      };
      return { api, push: (e: LiveEvent) => act(() => onEvent(e)) };
    }
    const ts = '2026-01-01T11:00:00Z';
    const stamps = () => screen.queryAllByRole('group').filter((g) => g.className === 'stamp-card');

    it('stamps a quarantined tool and denials for the three reasons, nothing else', async () => {
      const { api, push } = fakeLive();
      render(<LiveView live={api} />);
      await screen.findByRole('status');
      push({ kind: 'call_denied', ts, alias: 'crypt', tool: 'a', reason: 'tool_unmapped' });
      push({ kind: 'call_allowed', ts, alias: 'crypt', tool: 'b' });
      push({ kind: 'call_denied', ts, alias: 'crypt', tool: 'c' });
      expect(stamps()).toHaveLength(0);

      push({ kind: 'tool_quarantined', ts, alias: 'crypt', tool: 'q' });
      push({ kind: 'call_denied', ts, alias: 'crypt', tool: 'i', reason: 'identity_mismatch' });
      push({ kind: 'call_denied', ts, alias: 'crypt', tool: 'c2', reason: 'tool_changed' });
      const names = stamps().map((g) => g.getAttribute('aria-label') ?? '');
      expect(names).toHaveLength(3);
      expect(names.some((n) => n.startsWith('Not who you invited: crypt / q.'))).toBe(true);
      expect(names.some((n) => n.includes('crypt / i.') && n.includes('not the one you approved'))).toBe(true);
      expect(names.some((n) => n.includes('crypt / c2.') && n.includes('changed since'))).toBe(true);
      // The view shows at most three stamped cards.
      push({ kind: 'call_denied', ts, alias: 'crypt', tool: 'q2', reason: 'tool_quarantined' });
      expect(stamps()).toHaveLength(3);
    });
  });

  it('only animates the stamp when motion is allowed', () => {
    const css = readFileSync(resolve(process.cwd(), 'src', 'console', 'console.css'), 'utf8');
    const gate = css.indexOf('@media (prefers-reduced-motion: no-preference)', css.indexOf('.stamp-card'));
    expect(gate).toBeGreaterThan(-1);
    expect(css.slice(0, gate)).not.toContain('stamp-down');
    expect(css.slice(gate)).toContain('animation: stamp-down');
  });
});
