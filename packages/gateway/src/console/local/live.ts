// Live source: reads a running `serve --http` gateway's GET /events with an invitation the console
// mints for itself (tool `uninvited__events` on `/events/`). The invitation lives only in the
// closure of one connection attempt; it is never returned, logged, or sent to a browser. Events are
// reduced to five fields. On loss the source reconnects with capped exponential backoff and `?since=`.
import { PolicyError } from '../../upstream-policy.js';
import type { UpstreamPolicy } from '../../upstream-policy.js';
import { ConsoleError } from '../types.js';
import type { LiveEvent, LiveSource, LiveSourceStatus, LiveStatus } from '../types.js';

export interface LiveDeps {
  policy: UpstreamPolicy;
  /** Returns a fresh serialized events invitation. `session` is set only when the user supplied one. */
  mintToken: (session?: string) => string;
  fetch?: typeof fetch;
  /** Delay before reconnect attempt n (0-based). Default: 500 ms doubling to 30 s. */
  backoffMs?: (attempt: number) => number;
  /** Largest SSE line kept. Longer ones restart the connection. Default 64 KiB. */
  maxLineBytes?: number;
}

const MAX_SESSION_LENGTH = 256;
const MAX_LISTENERS = 16;

export function defaultBackoff(attempt: number): number {
  return Math.min(30_000, 500 * 2 ** Math.min(attempt, 10));
}

/** Keeps the five relayed fields, each only if it is a string. */
export function toLiveEvent(o: unknown): LiveEvent | undefined {
  if (typeof o !== 'object' || o === null || Array.isArray(o)) return undefined;
  const r = o as Record<string, unknown>;
  if (typeof r['kind'] !== 'string' || typeof r['ts'] !== 'string') return undefined;
  const e: LiveEvent = { kind: r['kind'], ts: r['ts'] };
  if (typeof r['alias'] === 'string') e.alias = r['alias'];
  if (typeof r['tool'] === 'string') e.tool = r['tool'];
  if (typeof r['reason'] === 'string') e.reason = r['reason'];
  return e;
}

export function createLiveSource(deps: LiveDeps): LiveSource {
  const doFetch = deps.fetch ?? fetch;
  const backoff = deps.backoffMs ?? defaultBackoff;
  const maxLine = deps.maxLineBytes ?? 64 * 1024;
  const listeners = new Set<(e: LiveEvent) => void>();
  let status: LiveStatus = 'idle';
  let display: string | undefined;
  let abort: AbortController | undefined;
  let timer: NodeJS.Timeout | undefined;
  let generation = 0;

  const snapshot = (): LiveSourceStatus => (display === undefined ? { status } : { status, url: display });

  function emit(e: LiveEvent): void {
    for (const fn of listeners) {
      try {
        fn(e);
      } catch {
        // a faulty listener must not stop the stream
      }
    }
  }

  function stop(): void {
    generation++;
    abort?.abort();
    abort = undefined;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  async function run(gen: number, eventsUrl: URL, session: string | undefined): Promise<void> {
    let attempt = 0;
    let since: string | undefined;
    while (gen === generation) {
      status = attempt === 0 && since === undefined ? 'connecting' : status;
      const ac = new AbortController();
      abort = ac;
      let sawData = false;
      try {
        const u = new URL(eventsUrl);
        if (since !== undefined) u.searchParams.set('since', since);
        const res = await doFetch(u, {
          headers: { Authorization: `Bearer ${deps.mintToken(session)}`, Accept: 'text/event-stream' },
          signal: ac.signal,
          redirect: 'error',
        });
        if (gen !== generation) return;
        if (res.status === 401 || res.status === 403) {
          status = 'unauthorized';
          await res.body?.cancel().catch(() => {});
        } else if (!res.ok || res.body === null) {
          status = 'disconnected';
          await res.body?.cancel().catch(() => {});
        } else {
          status = 'connected';
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            sawData = true;
            buf += decoder.decode(value, { stream: true });
            let nl: number;
            while ((nl = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, nl).replace(/\r$/, '');
              buf = buf.slice(nl + 1);
              if (!line.startsWith('data:')) continue;
              let parsed: unknown;
              try {
                parsed = JSON.parse(line.slice(5).trim());
              } catch {
                continue;
              }
              const ev = toLiveEvent(parsed);
              if (ev === undefined) continue;
              if (since === undefined || Date.parse(ev.ts) > Date.parse(since)) since = ev.ts;
              emit(ev);
            }
            if (buf.length > maxLine) {
              await reader.cancel().catch(() => {});
              break;
            }
          }
          if (gen === generation) status = 'disconnected';
        }
      } catch {
        if (gen !== generation) return;
        status = 'disconnected';
      }
      if (gen !== generation) return;
      // A connection that delivered data resets the backoff.
      attempt = sawData ? 0 : attempt + 1;
      await new Promise<void>((resolve) => {
        timer = setTimeout(resolve, backoff(attempt));
        timer.unref();
      });
      timer = undefined;
    }
  }

  return {
    async configure(url, session) {
      let parsed: URL;
      try {
        parsed = new URL(url);
        deps.policy.checkUrl(parsed);
      } catch (e) {
        if (e instanceof PolicyError) throw new ConsoleError('policy_denied', 400);
        if (e instanceof TypeError) throw new ConsoleError('invalid_input', 400);
        throw e;
      }
      if (session !== undefined && (session === '' || session.length > MAX_SESSION_LENGTH)) {
        throw new ConsoleError('session_invalid', 400);
      }
      stop();
      const eventsUrl = new URL('/events', parsed.origin);
      display = parsed.origin;
      status = 'connecting';
      const gen = generation;
      void run(gen, eventsUrl, session);
      return snapshot();
    },
    async disconnect() {
      stop();
      status = 'idle';
      display = undefined;
      return snapshot();
    },
    async status() {
      return snapshot();
    },
    async subscribe(fn) {
      if (listeners.size >= MAX_LISTENERS) throw new ConsoleError('too_many', 429);
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}
