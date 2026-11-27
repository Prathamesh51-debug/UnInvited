import type { TrackerHistoryStore } from '@uninvited/gateway/hosted';
import type { UpstreamConnector } from '@uninvited/gateway';
import type { TrackerConfig } from './config.js';
import { pollOnce } from './scheduler.js';
import type { PollOptions } from './scheduler.js';

/** First poll runs this long after startup, never at import or during bind. */
export const FIRST_POLL_DELAY_MS = 5_000;

export interface TrackerHandle {
  /** Clears both timers. Idempotent. */
  stop(): void;
}

export interface StartTrackerOptions {
  config: TrackerConfig;
  store: TrackerHistoryStore;
  connector: UpstreamConnector;
  firstDelayMs?: number;
  pollOptions?: PollOptions;
  /** Called after each finished poll (tests). */
  onPoll?: () => void;
}

/**
 * Starts the poll timers when the tracker is enabled and returns a handle; returns undefined when the
 * list is empty. Timers are unref'd. A failed poll is swallowed so it can never crash the server.
 */
export function startTracker(o: StartTrackerOptions): TrackerHandle | undefined {
  if (!o.config.enabled) return undefined;
  const run = (): void => {
    pollOnce(o.config.servers, o.store, o.connector, o.pollOptions).then(
      () => o.onPoll?.(),
      () => o.onPoll?.(),
    );
  };
  const first = setTimeout(run, o.firstDelayMs ?? FIRST_POLL_DELAY_MS);
  first.unref();
  const every = setInterval(run, o.config.intervalMs);
  every.unref();
  let stopped = false;
  return {
    stop(): void {
      if (stopped) return;
      stopped = true;
      clearTimeout(first);
      clearInterval(every);
    },
  };
}
