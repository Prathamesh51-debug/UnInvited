import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, type DashboardApi, type SandboxEvent } from './api';
import { DelegationGraph } from './components/DelegationGraph';
import { DiffPanel } from './components/DiffPanel';
import { EventLog } from './components/EventLog';
import { Launcher } from './components/Launcher';
import { TokenInspector } from './components/TokenInspector';
import { buildGraph, type GraphModel } from './model/graph';
import { currentRun } from './model/run';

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

// Data-driven decorations (port map rows B5 and B12).

const stepNumbers = (model: GraphModel, keep: (state: string) => boolean): string[] =>
  model.edges.filter((e) => keep(e.state)).map((e) => `#${e.step}`);

/** The first header note: "WHO / INVITED C?? / #3 #4". */
export function headerNote(model: GraphModel): { who: string; denied: string } {
  const last = model.agents.at(-1);
  return {
    who: `INVITED ${last === undefined ? 'ANYONE' : last.id}??`,
    denied: stepNumbers(model, (s) => s !== 'lit').join(' '),
  };
}

/** The board sticky note: one line per edge state that has steps, or "Pick a scenario." */
export function noteLines(model: GraphModel): { text: string; red: boolean }[] {
  const lit = stepNumbers(model, (s) => s === 'lit');
  const blocked = stepNumbers(model, (s) => s === 'blocked');
  const changed = stepNumbers(model, (s) => s === 'changed');
  const lines: { text: string; red: boolean }[] = [];
  if (lit.length > 0) lines.push({ text: `${lit.join(', ')} got in.`, red: false });
  if (blocked.length > 0) lines.push({ text: `${blocked.join(', ')}: stopped at the door!`, red: true });
  if (changed.length > 0) lines.push({ text: `${changed.join(', ')} = the changeling`, red: false });
  return lines.length > 0 ? lines : [{ text: 'Pick a scenario.', red: false }];
}

function CorkGrain() {
  return (
    <svg className="cork" aria-hidden="true" focusable="false">
      <filter id="cork-noise">
        <feTurbulence type="fractalNoise" baseFrequency=".55" numOctaves={3} seed={3} />
        <feColorMatrix type="matrix" values="0 0 0 0 .2  0 0 0 0 .1  0 0 0 0 .02  0 0 0 .5 0" />
      </filter>
      <rect width="100%" height="100%" filter="url(#cork-noise)" />
    </svg>
  );
}

function HeaderDeco({ model }: { model: GraphModel }) {
  const { who, denied } = headerNote(model);
  return (
    <div className="deco" aria-hidden="true">
      <svg viewBox="0 0 520 150" aria-hidden="true" focusable="false">
        <g className="dthreads">
          <path className="dthread" d="M30 40 L210 110 L360 28 L500 96" />
          <path className="dthread" d="M30 40 L360 28" />
          <path className="dthread" d="M210 110 L500 96" />
        </g>
        <g transform="rotate(-6 120 78)">
          <rect className="dnote" x="70" y="34" width="132" height="92" />
          <text className="dhand" x="82" y="66">
            WHO
          </text>
          <text className="dhand" x="82" y="90">
            {who}
          </text>
          <text className="dhand red" x="82" y="114">
            {denied}
          </text>
        </g>
        <g transform="rotate(5 420 80)">
          <rect className="dnote pale" x="372" y="40" width="112" height="78" />
          <text className="dhand" x="384" y="72">
            follow the
          </text>
          <text className="dhand" x="384" y="96">
            invitation →
          </text>
        </g>
        <circle className="dpin r" cx="30" cy="40" r="8" />
        <circle className="dpin b" cx="210" cy="110" r="8" />
        <circle className="dpin y" cx="360" cy="28" r="8" />
        <circle className="dpin g" cx="500" cy="96" r="8" />
      </svg>
    </div>
  );
}

function BoardThreads() {
  return (
    <svg className="threads" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <path d="M1 3 L32 2 L80 3 L99 18" />
      <path d="M32 2 L31 22 L82 45" />
      <path d="M80 3 L31 22" />
      <path d="M2 55 L31 22 L40 71" />
      <path d="M82 45 L40 71 L97 74" />
      <path d="M2 55 L82 45" />
      <path d="M40 71 L60 99" />
      <path d="M97 74 L80 3" />
    </svg>
  );
}

export interface BoardProps {
  events: SandboxEvent[];
  scenarios: { name: string; title: string }[];
  running: boolean;
  notice: string;
  onRun: (name: string) => void;
  onReset: () => void;
}

/**
 * The whole page in v02's composition (port map rows B1 to B12, M1 to M3). Stateless, so the
 * visual parity check can render it with `renderToStaticMarkup`.
 */
export function Board({ events, scenarios, running, notice, onRun, onReset }: BoardProps) {
  const { steps, scenario } = currentRun(events);
  const model = buildGraph(steps);
  return (
    <div className="app page">
      <CorkGrain />
      <header className="top">
        <HeaderDeco model={model} />
        <div className="title">
          <h1>UnInvited</h1>
          <p className="sub tagline">MCP security gateway · Your AI agents can only go where the invitation allows.</p>
        </div>
      </header>
      <main className="board">
        <BoardThreads />
        <Launcher scenarios={scenarios} disabled={running} onRun={onRun} current={scenario}>
          <div className="toolbar">
            <button type="button" className="reset" onClick={onReset}>
              Reset
            </button>
          </div>
          {notice !== '' && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}
        </Launcher>
        <DelegationGraph model={model} scenario={scenario} />
        <TokenInspector steps={steps} />
        <DiffPanel steps={steps} />
        <EventLog events={events} />
        <div className="note" aria-hidden="true">
          {noteLines(model).map((l) => (
            <p key={l.text} className={l.red ? 'red' : undefined}>
              {l.text}
            </p>
          ))}
        </div>
      </main>
    </div>
  );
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
    <Board events={events} scenarios={scenarios} running={running} notice={notice} onRun={run} onReset={reset} />
  );
}
