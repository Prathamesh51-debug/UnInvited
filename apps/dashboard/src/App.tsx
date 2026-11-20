import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, type DashboardApi, type SandboxEvent } from './api';
import { EventLog } from './components/EventLog';
import { Launcher } from './components/Launcher';

const EXPIRED = 'Sandbox expired. Started a new one.';

function describeError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 429) {
      return err.retryAfter !== undefined
        ? `Too many requests. Try again in ${err.retryAfter} seconds.`
        : 'Too many requests. Try again later.';
    }
    return `Request failed (${err.code}).`;
  }
  return 'Something went wrong.';
}

export function App({ api }: { api: DashboardApi }) {
  const [scenarios, setScenarios] = useState<{ name: string; title: string }[]>([]);
  const [events, setEvents] = useState<SandboxEvent[]>([]);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState('');
  const sandboxId = useRef<string | null>(null);
  const closeStream = useRef<(() => void) | null>(null);
  const alive = useRef(true);

  const connect = useCallback(async () => {
    closeStream.current?.();
    closeStream.current = null;
    const id = await api.createSandbox();
    if (!alive.current) return;
    sandboxId.current = id;
    setEvents([]);
    closeStream.current = api.openEvents(
      id,
      (e) => setEvents((prev) => (prev.some((p) => p.id === e.id) ? prev : [...prev, e])),
      () => undefined,
    );
  }, [api]);

  useEffect(() => {
    alive.current = true;
    (async () => {
      try {
        const list = await api.scenarios();
        if (!alive.current) return;
        setScenarios(list);
        await connect();
      } catch (err) {
        if (alive.current) setNotice(describeError(err));
      }
    })();
    return () => {
      alive.current = false;
      closeStream.current?.();
      closeStream.current = null;
    };
  }, [api, connect]);

  const withSandbox = useCallback(
    async (action: (id: string) => Promise<void>) => {
      setNotice('');
      try {
        if (sandboxId.current === null) await connect();
        await action(sandboxId.current as string);
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          try {
            await connect();
            if (alive.current) setNotice(EXPIRED);
          } catch (inner) {
            if (alive.current) setNotice(describeError(inner));
          }
        } else if (alive.current) {
          setNotice(describeError(err));
        }
      }
    },
    [connect],
  );

  const run = async (name: string) => {
    setRunning(true);
    try {
      await withSandbox(async (id) => {
        await api.runScenario(id, name);
      });
    } finally {
      if (alive.current) setRunning(false);
    }
  };

  const reset = () =>
    withSandbox(async (id) => {
      await api.reset(id);
      setEvents([]);
    });

  return (
    <main className="app">
      <h1>UnInvited</h1>
      <p className="tagline">Your AI agents can only go where the invitation allows.</p>
      <Launcher scenarios={scenarios} disabled={running} onRun={run} />
      <div className="toolbar">
        <button type="button" onClick={reset}>
          Reset
        </button>
      </div>
      {notice !== '' && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <EventLog events={events} />
    </main>
  );
}
