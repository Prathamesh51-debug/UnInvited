import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { LiveSourceStatus } from '@uninvited/gateway/console-types';
import { ConsoleApiError, describeError } from './consoleApi';
import type { LiveApi } from './liveApi';
import {
  BOARD_NOTES,
  MAX_NOTES,
  NO_FILTERS,
  boundNotes,
  distinct,
  filterNotes,
  kindLabel,
  noteFromAudit,
  noteFromLive,
  type Filters,
  type Note,
} from './liveModel';

import { QuarantineStamp, isStampedEvent } from './QuarantineStamp';

/** Most stamped cards shown above the corkboard. */
const MAX_STAMPS = 3;

export type StreamStatus = 'idle' | 'connecting' | 'connected' | 'disconnected' | 'unauthorized';

const STATUS_TEXT: Record<StreamStatus, string> = {
  idle: 'Idle. Not listening for live events.',
  connecting: 'Connecting to the live relay…',
  connected: 'Connected. Live events appear as they happen.',
  disconnected: 'Disconnected. Live events have stopped. Press Reconnect to listen again.',
  unauthorized: 'Unauthorized. The gateway refused the events invitation, or the console session ended.',
};

const COLS = 3;
const NOTE_W = 180;
const NOTE_H = 96;
const GAP = 16;
const BOARD_W = COLS * NOTE_W + (COLS + 1) * GAP;

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function clock(ts: string): string {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? ts : d.toISOString().slice(11, 19);
}

/** What the banner shows: the browser stream, unless the gateway source itself is unhealthy. */
export function effectiveStatus(stream: StreamStatus, source: LiveSourceStatus['status'] | null): StreamStatus {
  if (stream !== 'connected') return stream;
  if (source === 'unauthorized' || source === 'disconnected') return source;
  return 'connected';
}

function Board({ notes }: { notes: Note[] }) {
  const shown = notes.slice(0, BOARD_NOTES);
  const rows = Math.max(1, Math.ceil(shown.length / COLS));
  const height = rows * (NOTE_H + GAP) + GAP;
  return (
    <svg
      className="live-board"
      viewBox={`0 0 ${BOARD_W} ${height}`}
      role="img"
      aria-label={`Corkboard of the ${shown.length} newest events. The table below lists the same events as text.`}
      focusable="false"
    >
      <rect className="live-cork" x="0" y="0" width={BOARD_W} height={height} />
      {shown.map((n, i) => {
        const x = GAP + (i % COLS) * (NOTE_W + GAP);
        const y = GAP + Math.floor(i / COLS) * (NOTE_H + GAP);
        return (
          <g key={n.id} className={`live-note live-${n.tone}${n.source === 'live' ? ' fresh' : ''}`}>
            <rect className="live-paper" x={x} y={y} width={NOTE_W} height={NOTE_H} />
            <circle className="live-pin" cx={x + NOTE_W / 2} cy={y + 9} r="6" />
            <text className="live-kind" x={x + 10} y={y + 32}>
              {clip(kindLabel(n.kind), 22)}
            </text>
            <text className="live-line" x={x + 10} y={y + 52}>
              {clip(`${n.alias ?? '-'} / ${n.tool ?? '-'}`, 26)}
            </text>
            <text className="live-line" x={x + 10} y={y + 70}>
              {clip(n.reason ?? '', 26)}
            </text>
            <text className="live-time" x={x + 10} y={y + 88}>
              {clock(n.ts)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function FilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: string[];
  onChange: (v: string) => void;
}) {
  return (
    <label className="pick">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">All</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Audit history plus the live relay, drawn as notes on a corkboard with a text table beside it. */
export function LiveView({ live, hosted = false }: { live: LiveApi; hosted?: boolean }) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [stream, setStream] = useState<StreamStatus>('idle');
  const [source, setSource] = useState<LiveSourceStatus['status'] | null>(null);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [error, setError] = useState('');
  const [url, setUrl] = useState('');
  const [gatewaySession, setGatewaySession] = useState('');
  const counter = useRef(0);
  const abort = useRef<AbortController | null>(null);

  const add = useCallback((incoming: Note[]) => {
    setNotes((cur) => boundNotes([...incoming, ...cur], MAX_NOTES));
  }, []);

  const stop = useCallback(() => {
    abort.current?.abort();
    abort.current = null;
  }, []);

  const start = useCallback(() => {
    stop();
    const ctl = new AbortController();
    abort.current = ctl;
    setStream('connecting');
    live
      .stream(
        (e) => {
          counter.current += 1;
          add([noteFromLive(e, counter.current)]);
        },
        () => setStream('connected'),
        ctl.signal,
      )
      .then(
        () => {
          if (!ctl.signal.aborted) setStream('disconnected');
        },
        (err: unknown) => {
          if (ctl.signal.aborted) return;
          setStream(err instanceof ConsoleApiError && err.status === 401 ? 'unauthorized' : 'disconnected');
        },
      );
  }, [live, add, stop]);

  useEffect(() => {
    let alive = true;
    live.auditHistory({ limit: MAX_NOTES }).then(
      (rows) => {
        if (!alive) return;
        add(
          rows.map((r) => {
            counter.current += 1;
            return noteFromAudit(r, counter.current);
          }),
        );
      },
      (err: unknown) => alive && setError(describeError(err)),
    );
    start();
    return () => {
      alive = false;
      stop();
    };
  }, [live, add, start, stop]);

  const connectGateway = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const pending = gatewaySession;
    setGatewaySession('');
    try {
      const s = await live.configureSource(url.trim(), pending === '' ? undefined : pending);
      setSource(s.status);
    } catch (err) {
      setError(describeError(err));
    }
  };

  const disconnectGateway = async () => {
    setError('');
    try {
      const s = await live.disconnectSource();
      setSource(s.status);
    } catch (err) {
      setError(describeError(err));
    }
  };

  const shown = useMemo(() => filterNotes(notes, filters), [notes, filters]);
  const stamped = useMemo(() => shown.filter((n) => isStampedEvent(n.kind, n.reason)).slice(0, MAX_STAMPS), [shown]);
  const status = effectiveStatus(stream, source);
  const setFilter = (key: keyof Filters) => (v: string) => setFilters((f) => ({ ...f, [key]: v }));

  return (
    <section className="card live" aria-labelledby="live-h">
      <h2 id="live-h">Live</h2>
      <p className="cap">
        What the gateway allowed and denied, newest first. Only the kind, time, server, tool, and reason code are shown.
      </p>
      <p className={`live-status live-status-${status}`} role="status" data-status={status}>
        <span className="tag">Status</span> <span>{STATUS_TEXT[status]}</span>
      </p>
      {error !== '' && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions">
        {stream === 'idle' || stream === 'disconnected' || stream === 'unauthorized' ? (
          <button type="button" className="plain-btn primary" onClick={start}>
            {stream === 'idle' ? 'Listen' : 'Reconnect'}
          </button>
        ) : (
          <button
            type="button"
            className="plain-btn"
            onClick={() => {
              stop();
              setStream('idle');
            }}
          >
            Stop listening
          </button>
        )}
      </div>

      {!hosted && (
      <form className="console-form" onSubmit={connectGateway} aria-labelledby="gw-h">
        <h3 id="gw-h">Gateway to watch</h3>
        <label>
          Gateway events URL
          <input
            type="url"
            value={url}
            placeholder="http://127.0.0.1:8787/events"
            autoComplete="off"
            required
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
        <label>
          Gateway session (optional)
          <input
            type="password"
            value={gatewaySession}
            autoComplete="off"
            onChange={(e) => setGatewaySession(e.target.value)}
          />
        </label>
        <div className="form-actions">
          <button type="submit" className="plain-btn primary">
            Watch this gateway
          </button>
          <button type="button" className="plain-btn" onClick={disconnectGateway}>
            Stop watching
          </button>
        </div>
      </form>
      )}

      <div className="live-filters" role="group" aria-label="Filter events">
        <FilterSelect label="Kind" value={filters.kind} options={distinct(notes, (n) => n.kind)} onChange={setFilter('kind')} />
        <FilterSelect label="Tool" value={filters.tool} options={distinct(notes, (n) => n.tool)} onChange={setFilter('tool')} />
        <FilterSelect label="Server" value={filters.server} options={distinct(notes, (n) => n.alias)} onChange={setFilter('server')} />
      </div>

      {shown.length === 0 ? (
        <p className="cap">No events match yet.</p>
      ) : (
        <>
          {stamped.length > 0 && (
            <div className="stamp-list" role="group" aria-label="Calls stopped because the tool is not who you invited">
              {stamped.map((n) => (
                <QuarantineStamp key={n.id} alias={n.alias} tool={n.tool} reason={n.reason} />
              ))}
            </div>
          )}
          <Board notes={shown} />
          <table className="live-table">
            <caption>
              Events, newest first ({shown.length} of {notes.length} kept, at most {MAX_NOTES})
            </caption>
            <thead>
              <tr>
                <th scope="col">Time (UTC)</th>
                <th scope="col">Kind</th>
                <th scope="col">Server</th>
                <th scope="col">Tool</th>
                <th scope="col">Reason</th>
                <th scope="col">From</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((n) => (
                <tr key={n.id}>
                  <td>{clock(n.ts)}</td>
                  <td>
                    <span className={`status ${n.tone === 'deny' ? 'bad' : n.tone === 'allow' ? 'ok' : ''}`}>
                      {kindLabel(n.kind)}
                    </span>
                  </td>
                  <td>{n.alias ?? ''}</td>
                  <td>{n.tool ?? ''}</td>
                  <td>{n.reason ?? ''}</td>
                  <td>{n.source}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
