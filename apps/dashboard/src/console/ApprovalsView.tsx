import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApprovalDecision, PendingApprovalView } from '@uninvited/gateway/console-types';
import { ConsoleApiError, describeError } from './consoleApi';
import type { ApprovalsApi } from './approvalsApi';

export const DEFAULT_POLL_MS = 2000;
const MIN_POLL_MS = 500;
const MAX_POLL_MS = 30000;

/** Bounds the refresh interval so a bad prop cannot flood the API or stop refreshing. */
export function clampPollMs(ms: number): number {
  if (!Number.isFinite(ms)) return DEFAULT_POLL_MS;
  return Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, Math.round(ms)));
}

function timeLeft(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
}

function decisionMessage(err: unknown): string {
  if (err instanceof ConsoleApiError) {
    if (err.code === 'not_found') return 'That request is gone. It was already answered or it lapsed.';
    if (err.code === 'conflict') return 'That request was already decided.';
  }
  return describeError(err);
}

interface Snapshot {
  items: PendingApprovalView[];
  at: number;
}

/**
 * Calls waiting for a person. Shows names, the normalized resource, and a redacted preview only when
 * the server sent one. Refreshes on a bounded timer and whenever `refreshSignal` changes
 * (the shell bumps it on `approval_` events).
 */
export function ApprovalsView({
  api,
  refreshSignal = 0,
  pollMs = DEFAULT_POLL_MS,
}: {
  api: ApprovalsApi;
  refreshSignal?: number;
  pollMs?: number;
}) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const view = await api.list();
      if (!mounted.current) return;
      setSnap({ items: view.pending, at: Date.now() });
      setError('');
    } catch (err) {
      if (mounted.current) setError(describeError(err));
    }
  }, [api]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshSignal]);

  useEffect(() => {
    const id = setInterval(() => void refresh(), clampPollMs(pollMs));
    return () => clearInterval(id);
  }, [refresh, pollMs]);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const decide = async (p: PendingApprovalView, decision: ApprovalDecision) => {
    setBusy(p.id);
    setMessage('');
    try {
      await api.decide(p.id, decision);
      setMessage(decision === 'allow' ? `Allowed ${p.alias}/${p.tool} once.` : `Denied ${p.alias}/${p.tool}.`);
    } catch (err) {
      setMessage(decisionMessage(err));
    } finally {
      if (mounted.current) {
        setBusy(null);
        // The decided row leaves the list; keep keyboard focus on a stable element.
        headingRef.current?.focus();
      }
    }
    await refresh();
  };

  const items = snap?.items ?? null;
  return (
    <section className="card servers" aria-labelledby="approvals-h">
      <h2 id="approvals-h" ref={headingRef} tabIndex={-1}>
        Approvals
      </h2>
      <p className="cap">
        Calls the gateway is holding for your answer. Allow once releases that one call. Deny refuses it.
      </p>
      <p className="status-line" role="status">
        {message}
      </p>
      {error !== '' && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      {items === null ? (
        error === '' && <p className="cap">Loading approvals…</p>
      ) : items.length === 0 ? (
        <p className="cap">Nothing is waiting for approval.</p>
      ) : (
        <ul className="item-list">
          {items.map((p) => {
            const left = p.expiresInMs - (snap !== null ? Math.max(0, now - snap.at) : 0);
            const name = `${p.alias}/${p.tool}`;
            return (
              <li key={p.id} className="item">
                <h3>{name}</h3>
                <p>
                  <span className="tag">{p.state === 'held' ? 'Waiting' : 'Lapsed, retry after allowing'}</span>
                  {' · '}
                  {left > 0 ? `${timeLeft(left)} left` : 'Expired'}
                </p>
                {p.resource !== undefined && (
                  <p>
                    Resource: <code>{p.resource}</code>
                  </p>
                )}
                <p>
                  Arguments:{' '}
                  {p.argNames.length === 0 ? 'none' : p.argNames.map((n) => <code key={n}>{n} </code>)}
                </p>
                {p.preview !== undefined && (
                  <>
                    <p className="cap">Redacted preview</p>
                    <ul className="plain-list">
                      {Object.entries(p.preview).map(([k, v]) => (
                        <li key={k}>
                          <code>{k}</code>: {v}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                <div className="form-actions">
                  <button
                    type="button"
                    className="plain-btn primary"
                    disabled={busy !== null}
                    aria-label={`Allow once ${name}`}
                    onClick={() => void decide(p, 'allow')}
                  >
                    Allow once
                  </button>
                  <button
                    type="button"
                    className="plain-btn danger"
                    disabled={busy !== null}
                    aria-label={`Deny ${name}`}
                    onClick={() => void decide(p, 'deny')}
                  >
                    Deny
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
