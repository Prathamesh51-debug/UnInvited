import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ApiError, type DashboardApi, type SandboxEvent } from './api';
import { DelegationGraph } from './components/DelegationGraph';
import { DiffPanel } from './components/DiffPanel';
import { dedupe, EventLog } from './components/EventLog';
import { Launcher } from './components/Launcher';
import { buildGraph, type GraphModel } from './model/graph';
import { currentRun } from './model/run';

const REAL_WORLD_EXAMPLES: Readonly<Record<string, { label: string; text: string; source: string; href: string }>> = {
  'legit-delegation': {
    label: 'A real-world permission pattern',
    text: 'Google Cloud lets operators give a short-lived credential access to fewer resources. This demo applies that idea to a helper that only needs one test report.',
    source: 'Google Cloud credential access boundaries',
    href: 'https://docs.cloud.google.com/iam/docs/downscoping-short-lived-credentials',
  },
  'escalation-attempt': {
    label: 'GitHub MCP research demonstration',
    text: 'Researchers showed an agent exposing private repository information after reading an untrusted public issue. A narrow grant can block private reads and publishing calls that pass through the gateway.',
    source: 'Invariant Labs research',
    href: 'https://invariantlabs.ai/blog/mcp-github-vulnerability',
  },
  'changeling-swap': {
    label: 'MCP tool-change research demonstration',
    text: 'Researchers showed why an MCP tool cannot be trusted indefinitely after approval. In this demo, UnInvited blocks a repeat call when the tool definition differs from the one approved.',
    source: 'Invariant Labs tool poisoning research',
    href: 'https://invariantlabs.ai/blog/mcp-security-notification-tool-poisoning-attacks',
  },
  'stale-token-after-swap': {
    label: 'Related vulnerability in Cursor',
    text: 'Check Point documented that prior approval could carry over after an MCP server configuration changed. This demo covers a related case: a grant tied to an old tool version is denied after the update is approved.',
    source: 'Check Point Research',
    href: 'https://research.checkpoint.com/2025/cursor-vulnerability-mcpoison/',
  },
  'path-traversal': {
    label: 'Related folder-boundary failure in Apache',
    text: 'Apache disclosed a flaw that exposed files outside the intended folder. UnInvited enforces a folder boundary for mapped MCP file requests. Apache itself needs its own fix.',
    source: 'Apache security advisory',
    href: 'https://httpd.apache.org/security/vulnerabilities_24.html#CVE-2021-41773',
  },
};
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
  const pinShading = useId();
  return (
    <div className="deco" aria-hidden="true">
      <svg viewBox="0 0 520 150" aria-hidden="true" focusable="false">
        <defs>
          <radialGradient id={pinShading} cx="30%" cy="26%" r="77%">
            <stop offset="0%" stopColor="var(--color-surface)" stopOpacity="0.86" />
            <stop offset="42%" stopColor="var(--color-surface)" stopOpacity="0.14" />
            <stop offset="100%" stopColor="var(--color-text)" stopOpacity="0.62" />
          </radialGradient>
        </defs>
        <g className="dthreads">
          <path className="dthread" d="M30 40 L210 110 L360 28 L500 96" />
          <path className="dthread" d="M30 40 L360 28" />
          <path className="dthread" d="M210 110 L500 96" />
        </g>
        <g transform="rotate(-6 120 78)">
          <rect className="dnote" x="70" y="34" width="132" height="92" />
          <text className="dhand" x="82" y="57">WHO</text>
          <text className="dhand" x="82" y="79">INVITED{' '}<tspan x="82" y="101">{who.slice('INVITED '.length)}</tspan></text>
          <text className="dhand red" x="82" y="118">{denied}</text>
        </g>
        <g transform="rotate(5 420 80)">
          <rect className="dnote pale" x="372" y="40" width="112" height="78" />
          <text className="dhand follow" x="384" y="72">
            follow the
          </text>
          <text className="dhand follow" x="384" y="96">
            invitation →
          </text>
        </g>
        {([['r', 30, 40], ['b', 210, 110], ['y', 360, 28], ['g', 500, 96]] as const).map(([color, x, y]) => (
          <g key={color}>
            <circle className={"dpin " + color} cx={x} cy={y} r="8" />
            <circle fill={"url(#" + pinShading + ")"} cx={x} cy={y} r="8" />
          </g>
        ))}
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
  const uniqueEvents = dedupe(events);
  const runStart = uniqueEvents.map((event) => event.type).lastIndexOf('run_started');
  const runEvents = uniqueEvents.slice(Math.max(0, runStart));
  const model = buildGraph(steps);
  const example = scenario ? REAL_WORLD_EXAMPLES[scenario] : undefined;
  return (
    <div className="app page">
      <CorkGrain />
      <header className="top">
        <HeaderDeco model={model} />
        <div className="title">
          <h1>UnInvited</h1>
          <p className="sub tagline">Give AI agents access to only the MCP tools and files they need.</p>
          <p className="intro-copy">
            UnInvited checks each call against the agent’s permissions and the approved tool version.
            It blocks out-of-scope calls and calls to tools that have changed.
          </p>
          <div className="demo-actions">
            <form action="/connect" method="get">
              <button type="submit">Connect your MCP server</button>
            </form>
            <a href="/setup-guide.html">Setup Guide</a>
          </div>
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
        <div className="scenario-side">
          <section className="card inspector">
            <span className="up" aria-hidden="true"></span>
            <h2>What happened?</h2>
            <p>You ask an AI helper to read one report and find out why your app test failed.</p>
            {model.edges.length === 0 ? (
              <p>Choose a scenario in the <strong>Launcher</strong> to see what the helper requests and how UnInvited responds.</p>
            ) : (
              <ol className="demo-decisions">
                {model.edges.map((edge) => (
                  <li key={edge.step}>
                    <strong>{edge.state === 'lit' ? 'Allowed' : 'Blocked'}</strong>{' '}
                    {edge.target === 'mailer'
                      ? '— The helper asked to email a copy. Its permission only covers reading.'
                      : edge.state === 'lit'
                        ? '— The helper asked to open your test report. Its permission covers that file.'
                        : scenario === 'stale-token-after-swap'
                          ? '— The helper tried again with permission tied to the old tool version.'
                          : edge.state === 'changed'
                            ? '— The helper tried the same read after the tool changed.'
                            : '— The helper asked to read a report outside its assigned folder.'}
                  </li>
                ))}
              </ol>
            )}
            {example && (
              <div className="real-world-example">
                <h3>{example.label}</h3>
                <p>{example.text}</p>
                <p><a href={example.href}>{example.source}</a></p>
              </div>
            )}
          </section>
          <DiffPanel steps={steps} />
        </div>
        <EventLog events={runEvents} />
        <div className="note" aria-hidden="true" hidden={model.edges.length === 0}>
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
