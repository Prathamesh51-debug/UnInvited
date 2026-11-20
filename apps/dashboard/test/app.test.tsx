import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiError, type SandboxEvent } from '../src/api';
import { App } from '../src/App';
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
    expect(container.querySelectorAll('li')).toHaveLength(2);
    expect(container.textContent).toContain('Allowed');
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(container.querySelectorAll('li')).toHaveLength(0));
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
