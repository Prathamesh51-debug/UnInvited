import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiError, type SandboxEvent } from '../src/api';
import { App, Board } from '../src/App';
import { FIXTURES, SCENARIO_NAMES, traceEvents } from './events';
import { makeFakeApi } from './fake-api';

afterEach(cleanup);

const allowEvent = (id: number): SandboxEvent => ({
  id,
  type: 'audit',
  data: { agent: 'agent-a', event: { kind: 'call', tool: 'crypt__read_file', verdict: 'ALLOW', reasons: [] } } as never,
});

describe('App', () => {
  it('lists scenarios, creates a sandbox, and opens the stream on mount', async () => {
    const api = makeFakeApi();
    render(<App api={api} />);
    expect(await screen.findByRole('button', { name: 'Legit delegation' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Changeling swap' })).toBeTruthy();
    await waitFor(() => expect(api.created).toBe(1));
  });

  it('disables scenario buttons while a run is pending', async () => {
    const api = makeFakeApi();
    let release!: () => void;
    api.runGate = new Promise((r) => (release = r));
    render(<App api={api} />);
    const button = (await screen.findByRole('button', { name: 'Legit delegation' })) as HTMLButtonElement;
    await waitFor(() => expect(api.created).toBe(1));
    fireEvent.click(button);
    await waitFor(() => expect(button.disabled).toBe(true));
    expect((screen.getByRole('button', { name: 'Changeling swap' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => release());
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(api.runs).toEqual(['legit-delegation']);
  });

  it('shows streamed events once and clears them on reset', async () => {
    const api = makeFakeApi();
    const { container } = render(<App api={api} />);
    await waitFor(() => expect(api.created).toBe(1));
    act(() => {
      api.emit(allowEvent(1));
      api.emit(allowEvent(1));
      api.emit(allowEvent(2));
    });
    expect(container.querySelectorAll('.event-log li')).toHaveLength(2);
    expect(container.textContent).toContain('Allowed');
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(container.querySelectorAll('.event-log li')).toHaveLength(0));
    expect(api.resets).toBe(1);
  });

  it('starts a new sandbox and shows a notice on 404', async () => {
    const api = makeFakeApi();
    api.runError = new ApiError(404, 'not_found');
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Legit delegation' }));
    expect(await screen.findByText('Sandbox expired. Started a new one.')).toBeTruthy();
    expect(api.created).toBe(2);
    expect(api.closed).toBe(1);
  });

  it('shows the Retry-After seconds on 429', async () => {
    const api = makeFakeApi();
    api.runError = new ApiError(429, 'rate_limited', 12);
    render(<App api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Legit delegation' }));
    expect((await screen.findByRole('status')).textContent).toContain('12 seconds');
  });

  it('renders no style attributes', async () => {
    const api = makeFakeApi();
    const { container } = render(<App api={api} />);
    await screen.findByRole('button', { name: 'Legit delegation' });
    act(() => api.emit(allowEvent(1)));
    expect(container.querySelector('[style]')).toBeNull();
  });
});

async function mountApp() {
  const api = makeFakeApi();
  const view = render(<App api={api} />);
  await screen.findByRole('button', { name: 'Legit delegation' });
  await waitFor(() => expect(api.created).toBe(1));
  const play = (events: SandboxEvent[]) =>
    act(() => {
      for (const e of events) api.emit(e);
    });
  return { api, container: view.container, play };
}

const graphHeading = (c: HTMLElement) => c.querySelector('.card.graph h2')?.textContent;

describe('App visuals', () => {
  it.each(SCENARIO_NAMES)('shows the graph, real-world example, and diff for %s without style attributes', async (name) => {
    const { container, play } = await mountApp();
    play(traceEvents(FIXTURES[name]));
    expect(graphHeading(container)).toBe(`Delegation graph: ${name}`);
    expect(container.querySelectorAll('.card.graph .edge').length).toBeGreaterThan(0);
    expect(container.querySelector('.card.inspector .real-world-example a')).not.toBeNull();
    expect(container.querySelector('.diff-table') !== null).toBe(name === 'changeling-swap');
    expect(container.querySelector('[style]')).toBeNull();
  });

  it('replaces the first run with the second, and reset empties the views', async () => {
    const { api, container, play } = await mountApp();
    play(traceEvents(FIXTURES['changeling-swap'], 1));
    expect(container.querySelector('.diff-table')).not.toBeNull();
    play(traceEvents(FIXTURES['legit-delegation'], 100));
    expect(graphHeading(container)).toBe('Delegation graph: legit-delegation');
    expect(container.querySelector('.diff-table')).toBeNull();
    expect(container.querySelectorAll('.card.graph .edge')).toHaveLength(1);
    expect(container.querySelector('.card.graph .edge-changed')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(container.querySelectorAll('.event-log li')).toHaveLength(0));
    expect(api.resets).toBe(1);
    expect(container.querySelectorAll('.card.graph .edge')).toHaveLength(0);
    expect(container.querySelector('.real-world-example')).toBeNull();
    expect(container.querySelector('.diff-table')).toBeNull();
    expect(container.querySelector('.note')?.textContent).toBe('Pick a scenario.');
  });

  it("renders v02's composition with decorations hidden from assistive tech", async () => {
    const { container, play } = await mountApp();
    play(traceEvents(FIXTURES['escalation-attempt']));
    const page = container.querySelector('div.app.page');
    expect(page).not.toBeNull();
    for (const sel of [':scope > svg.cork', ':scope > header.top', 'header.top > .deco', 'header.top > .title', ':scope > main.board']) {
      expect(page?.querySelector(sel), sel).not.toBeNull();
    }
    expect(container.querySelector('.title h1')?.textContent).toBe('UnInvited');
    expect(container.querySelector('.title p.sub.tagline')).not.toBeNull();
    const board = container.querySelector('main.board') as HTMLElement;
    const children = [...board.children];
    expect(children[0]?.matches('svg.threads')).toBe(true);
    expect(children.at(-1)?.matches('div.note')).toBe(true);
    const cards = children.flatMap((el) => el.matches('.scenario-side') ? [...el.children] : [el]).filter((el) => el.matches('section.card'));
    expect(cards.map((el) => [...el.classList].filter((c) => c !== 'card'))).toEqual([
      ['launcher'],
      ['graph'],
      ['inspector'],
      ['diff'],
      ['log'],
    ]);
    for (const sel of ['svg.cork', 'svg.threads', '.deco', '.note']) {
      expect(container.querySelector(sel)?.getAttribute('aria-hidden'), sel).toBe('true');
    }
    const stubs = container.querySelectorAll('span.up');
    expect(stubs.length).toBe(4);
    for (const s of stubs) expect(s.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('svg.cork rect')?.getAttribute('filter')).toBe('url(#cork-noise)');
  });

  it("lists the escalation fixture's denied steps in the note and the header", async () => {
    const { container, play } = await mountApp();
    play(traceEvents(FIXTURES['escalation-attempt']));
    const lines = [...container.querySelectorAll('.note p')].map((p) => [p.textContent, p.className]);
    expect(lines).toEqual([['#3, #4: stopped at the door!', 'red']]);
    const hand = [...container.querySelectorAll('.deco .dhand')].map((t) => t.textContent);
    expect(hand.slice(0, 3)).toEqual(['WHO', 'INVITED C??', '#3 #4']);
  });

  it('lists allowed and changed steps in the note', async () => {
    const { container, play } = await mountApp();
    play(traceEvents(FIXTURES['legit-delegation']));
    expect(container.querySelector('.note')?.textContent).toBe('#3 got in.');
    play(traceEvents(FIXTURES['changeling-swap'], 100));
    const lines = [...container.querySelectorAll('.note p')].map((p) => p.textContent);
    expect(lines).toEqual(['#3 got in.', '#5 = the changeling']);
  });

  it("marks only the shown scenario's button with the ring", async () => {
    const { container, play } = await mountApp();
    expect(container.querySelector('.btns button.on')).toBeNull();
    expect(container.querySelector('.note')?.textContent).toBe('Pick a scenario.');
    expect([...container.querySelectorAll('.deco .dhand')][1]?.textContent).toBe('INVITED ANYONE??');
    play(traceEvents(FIXTURES['changeling-swap']));
    const on = [...container.querySelectorAll('.btns button.on')].map((b) => b.textContent);
    expect(on).toEqual(['Changeling swap']);
  });

  it('renders Board as static markup', () => {
    const html = renderToStaticMarkup(
      <Board
        events={traceEvents(FIXTURES['escalation-attempt'])}
        scenarios={[{ name: 'escalation-attempt', title: 'Escalation attempt' }]}
        running={false}
        notice=""
        onRun={() => undefined}
        onReset={() => undefined}
      />,
    );
    expect(html).toContain('class="app page"');
    expect(html).toContain('Delegation graph: escalation-attempt');
    expect(html).not.toContain('style=');
  });
});
