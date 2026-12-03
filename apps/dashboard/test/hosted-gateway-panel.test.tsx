// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceInfo } from '@uninvited/gateway/console-types';
import { createLiveApi } from '../src/console/liveApi';
import { createDemoApi, HOSTED_ROUTES, KEY_STORAGE_KEY, type DemoApi } from '../src/console/hosted/hostedApi';
import { HostedApp } from '../src/console/hosted/HostedApp';
import { axeViolations, setWidth } from './console-axe';
import { FAKE_TOKEN, makeFakeConsoleApi, type FakeConsoleApi } from './console-fake-api';
import { fakeHostedApi, KEY, memoryStorage } from './hosted-fake';
import { openMoreTab } from './console-more';

afterEach(cleanup);

const GATEWAY_URL = 'https://uninvited.example/mcp/abc';

function hostedFake(ephemeral: boolean, demo = { available: true, present: false, changed: false }): FakeConsoleApi {
  const fake = makeFakeConsoleApi();
  fake.info = async () =>
    ({
      id: 'abc',
      kind: 'hosted',
      label: 'workspace',
      authority: 'ed25519/00',
      hosted: { gatewayUrl: GATEWAY_URL, ephemeral, session: 's', demo, quotas: { servers: 5, tools: 50, invitations: 20 } },
    }) satisfies WorkspaceInfo;
  fake.connectEntries = async () => ({
    http: {
      name: 'uninvited-hosted',
      json: JSON.stringify({ url: GATEWAY_URL, headers: { Authorization: 'Bearer <invitation>' } }, null, 2),
    },
  });
  return fake;
}

function fakeDemo(): DemoApi & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    addDemo: async () => void calls.push('add'),
    setChangeling: async (c) => void calls.push(`changeling ${c}`),
  };
}

function open(fake: FakeConsoleApi, demo: DemoApi = fakeDemo(), status = { hosted: true, ephemeral: false, tracker: false }) {
  const storage = memoryStorage();
  storage.setItem(KEY_STORAGE_KEY, KEY);
  return render(
    <HostedApp
      storage={storage}
      api={fakeHostedApi({ status: async () => status })}
      makeConsoleApi={() => fake}
      makeDemo={() => demo}
    />,
  );
}

describe('ephemeral banner', () => {
  it('shows when the workspace reports ephemeral storage', async () => {
    open(hostedFake(true));
    const banner = await screen.findByTestId('ephemeral-banner');
    expect(banner.textContent).toMatch(/lost when the service restarts or is deployed/);
  });

  it('is absent when the workspace reports persistent storage', async () => {
    open(hostedFake(false), fakeDemo(), { hosted: true, ephemeral: true, tracker: false });
    await screen.findByText('Add an http server');
    await waitFor(() => expect(screen.queryByTestId('ephemeral-banner')).toBeNull());
  });

  it('falls back to the public status when the workspace says nothing', async () => {
    open(makeFakeConsoleApi(), fakeDemo(), { hosted: true, ephemeral: true, tracker: false });
    await screen.findByTestId('ephemeral-banner');
  });
});

describe('gateway panel', () => {
  it('shows the URL and an http-only entry with the placeholder and the settings note', async () => {
    open(hostedFake(true));
    fireEvent.click(screen.getByRole('button', { name: 'Gateway' }));
    const url = (await screen.findByLabelText('Gateway URL')) as HTMLInputElement;
    expect(url.value).toBe(GATEWAY_URL);
    const entry = (await screen.findByLabelText('http entry JSON')) as HTMLTextAreaElement;
    expect(entry.value).toContain('Bearer <invitation>');
    expect(entry.value).toContain(GATEWAY_URL);
    expect(screen.queryByLabelText('stdio entry JSON')).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy gateway URL' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy http entry' })).toBeTruthy();
    expect(document.body.textContent).toMatch(/never writes\s*\.kiro\/settings/);
  });

  it('fills a new token into the entry only inside the creation dialog', async () => {
    const fake = hostedFake(true);
    open(fake);
    fireEvent.click(screen.getByRole('button', { name: 'Invitations' }));
    await screen.findByText('Create an invitation');
    fireEvent.change(screen.getByLabelText('Label'), { target: { value: 'mine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create invitation' }));
    await screen.findByRole('dialog');
    fireEvent.click(await screen.findByText('Connect entries with this invitation filled in'));
    const box = (await screen.findByLabelText('http entry JSON')) as HTMLTextAreaElement;
    expect(box.value).toContain(`Bearer ${FAKE_TOKEN}`);
    fireEvent.click(screen.getByRole('button', { name: 'Close and forget the invitation' }));
    expect(document.body.innerHTML).not.toContain(FAKE_TOKEN);
  });
});

describe('demo controls', () => {
  it('adds the demo server', async () => {
    const demo = fakeDemo();
    open(hostedFake(true), demo);
    fireEvent.click(screen.getByRole('button', { name: 'Gateway' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add demo server' }));
    await waitFor(() => expect(demo.calls).toEqual(['add']));
  });

  it('flips the changeling and explains the effect', async () => {
    const demo = fakeDemo();
    open(hostedFake(true, { available: true, present: true, changed: false }), demo);
    fireEvent.click(screen.getByRole('button', { name: 'Gateway' }));
    const box = await screen.findByRole('checkbox', { name: /Changeling/ });
    expect(document.body.textContent).toContain('Not who you invited');
    fireEvent.click(box);
    await waitFor(() => expect(demo.calls).toEqual(['changeling true']));
  });

  it('says re-approving in the Tools view clears the quarantine', async () => {
    open(hostedFake(true, { available: true, present: true, changed: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Gateway' }));
    await screen.findByRole('checkbox', { name: /Changeling/ });
    expect(document.body.textContent).toMatch(/Re-approve the tool in the Tools view/);
    expect(document.body.textContent).not.toMatch(/Turn it off/);
  });

  it('stays ticked while the update is in flight and after the reload (B4)', async () => {
    let changed = false;
    let releasePut: () => void = () => undefined;
    const base = hostedFake(true, { available: true, present: true, changed: false });
    const real = base.info;
    base.info = async () => {
      const value = await real();
      return { ...value, hosted: { ...value.hosted!, demo: { available: true, present: true, changed } } };
    };
    const demo: DemoApi = {
      addDemo: async () => undefined,
      setChangeling: (c) =>
        new Promise<void>((resolve) => {
          releasePut = () => {
            changed = c;
            resolve();
          };
        }),
    };
    open(base, demo);
    fireEvent.click(screen.getByRole('button', { name: 'Gateway' }));
    const box = (await screen.findByRole('checkbox', { name: /Changeling/ })) as HTMLInputElement;
    fireEvent.click(box);
    expect(box.checked).toBe(true);
    releasePut();
    await waitFor(() => expect(box.disabled).toBe(false));
    expect(box.checked).toBe(true);
  });

  it('goes back to the server value when the update fails', async () => {
    const demo: DemoApi = { addDemo: async () => undefined, setChangeling: async () => Promise.reject(new Error('down')) };
    open(hostedFake(true, { available: true, present: true, changed: false }), demo);
    fireEvent.click(screen.getByRole('button', { name: 'Gateway' }));
    const box = (await screen.findByRole('checkbox', { name: /Changeling/ })) as HTMLInputElement;
    fireEvent.click(box);
    await screen.findByText('The service could not be reached.');
    expect(box.checked).toBe(false);
  });
  it('sends the documented requests', async () => {
    const fetchFn = vi.fn(async () => new Response('{}', { status: 200 }));
    const api = createDemoApi({ key: KEY, fetch: fetchFn as unknown as typeof fetch });
    await api.addDemo();
    await api.setChangeling(true);
    const calls = fetchFn.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map((c) => [c[1].method, c[0]])).toEqual([
      ['POST', HOSTED_ROUTES.demo],
      ['PUT', HOSTED_ROUTES.changeling],
    ]);
    expect(calls[1]![1].body).toBe('{"changed":true}');
    expect((calls[0]![1].headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
  });
});

describe('live in hosted mode', () => {
  it('reads /api/ws/live with the bearer key and parses frames', async () => {
    const frame = 'data: {"kind":"allowed","ts":"2026-01-01T00:00:00Z","alias":"demo","tool":"read_file","reason":"ok"}\n\n';
    const fetchFn = vi.fn(async () => new Response(frame, { status: 200 }));
    const live = createLiveApi({ session: KEY, base: HOSTED_ROUTES.consoleBase, fetch: fetchFn as unknown as typeof fetch });
    const seen: unknown[] = [];
    await live.stream((e) => seen.push(e), () => undefined, new AbortController().signal);
    const call = (fetchFn.mock.calls as unknown as Array<[string, RequestInit]>)[0]!;
    expect(call[0]).toBe(HOSTED_ROUTES.live);
    expect((call[1].headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    expect(seen).toHaveLength(1);
  });

  it('shows the Live tab without the gateway-to-watch form', async () => {
    const storage = memoryStorage();
    storage.setItem(KEY_STORAGE_KEY, KEY);
    render(
      <HostedApp
        storage={storage}
        api={fakeHostedApi()}
        makeConsoleApi={() => hostedFake(true)}
        makeLive={() => ({
          auditHistory: async () => [],
          configureSource: async () => ({ status: 'connected' }) as never,
          disconnectSource: async () => ({ status: 'disconnected' }) as never,
          stream: async () => undefined,
        })}
      />,
    );
    await openMoreTab('Live');
    await screen.findByRole('heading', { name: 'Live' });
    expect(screen.queryByText('Gateway to watch')).toBeNull();
  });
});

describe('accessibility', () => {
  it.each([375, 1280])('has zero axe violations at %i px', async (width) => {
    setWidth(width);
    const { container } = open(hostedFake(true, { available: true, present: true, changed: false }));
    await screen.findByTestId('ephemeral-banner');
    expect(await axeViolations(container)).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Gateway' }));
    await screen.findByRole('checkbox', { name: /Changeling/ });
    await screen.findByLabelText('http entry JSON');
    expect(await axeViolations(container)).toEqual([]);
    expect(container.querySelectorAll('[style]').length).toBe(0);
  });
});
