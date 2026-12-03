import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryTrackerStore } from '@uninvited/gateway/hosted';
import { loadTrackerConfig } from '../../src/tracker/config.js';
import { FIRST_POLL_DELAY_MS, startTracker } from '../../src/tracker/start.js';

const LIST = JSON.stringify([{ alias: 'demo', url: 'https://example.com/mcp' }]);

describe('startTracker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is disabled by default: no handle, no timers', () => {
    const config = loadTrackerConfig({});
    const connector = vi.fn();
    const handle = startTracker({ config, store: createMemoryTrackerStore(), connector });
    expect(handle).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('polls after a short delay, not at start, and survives a failing connector', async () => {
    const config = loadTrackerConfig({ TRACKER_SERVERS: LIST });
    expect(config.enabled).toBe(true);
    const store = createMemoryTrackerStore();
    const connector = vi.fn().mockRejectedValue(new Error('boom'));
    let polls = 0;
    const handle = startTracker({ config, store, connector, onPoll: () => polls++ });
    expect(handle).toBeDefined();
    expect(connector).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(FIRST_POLL_DELAY_MS + 1);
    expect(connector).toHaveBeenCalledTimes(1);
    expect(polls).toBe(1);
    const rows = await store.listHistory('demo', 10);
    expect(rows.map((r) => r.kind)).toEqual(['unreachable']);
    handle?.stop();
  });

  it('stop clears the timers so nothing polls afterwards', async () => {
    const config = loadTrackerConfig({ TRACKER_SERVERS: LIST });
    const connector = vi.fn().mockRejectedValue(new Error('boom'));
    const handle = startTracker({ config, store: createMemoryTrackerStore(), connector });
    expect(vi.getTimerCount()).toBe(2);
    handle?.stop();
    handle?.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(config.intervalMs * 2);
    expect(connector).not.toHaveBeenCalled();
  });

  it('waits for the active poll to finish writing before shutdown completes', async () => {
    const config = loadTrackerConfig({ TRACKER_SERVERS: LIST });
    const store = createMemoryTrackerStore();
    let rejectPoll!: (error: Error) => void;
    const pending = new Promise<never>((_resolve, reject) => { rejectPoll = reject; });
    const handle = startTracker({ config, store, connector: () => pending })!;
    await vi.advanceTimersByTimeAsync(FIRST_POLL_DELAY_MS);
    let stopped = false;
    const shutdown = Promise.resolve(handle.stop()).then(() => { stopped = true; });
    await Promise.resolve();
    expect(stopped).toBe(false);
    rejectPoll(new Error('upstream closed'));
    await shutdown;
    expect((await store.listHistory('demo', 10)).map(row => row.kind)).toEqual(['unreachable']);
  });
});
