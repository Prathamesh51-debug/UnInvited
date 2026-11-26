import { useEffect, useState } from 'react';
import type { InvitationView, UsageRow } from '@uninvited/gateway/console-types';
import { describeError, type ConsoleApi } from './consoleApi';

/** Budget counters, one row per budgeted block of each invitation. */
export function UsageView({ api }: { api: ConsoleApi }) {
  const [rows, setRows] = useState<UsageRow[] | null>(null);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    Promise.all([api.usage(), api.listInvitations()]).then(
      ([usage, invitations]: [UsageRow[], InvitationView[]]) => {
        if (!live) return;
        setLabels(Object.fromEntries(invitations.map((i) => [i.id, i.label])));
        setRows(usage);
      },
      (err: unknown) => live && setError(describeError(err)),
    );
    return () => {
      live = false;
    };
  }, [api]);

  return (
    <section className="card servers" aria-labelledby="usage-h">
      <h2 id="usage-h">Usage</h2>
      <p className="cap">Calls counted against each invitation&apos;s limit. Reading this page changes no count.</p>
      {error !== '' && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      {rows === null ? (
        error === '' && <p className="cap">Loading usage…</p>
      ) : rows.length === 0 ? (
        <p className="cap">No invitation has a call limit yet.</p>
      ) : (
        <ul className="item-list">
          {rows.map((r) => {
            const name = labels[r.invitationId] ?? r.invitationId;
            return (
              <li key={`${r.invitationId}:${r.revocationId}`} className="item">
                <h3>{name}</h3>
                <p>
                  {r.used} of {r.maxCalls} calls used
                </p>
                <progress max={r.maxCalls} value={Math.min(r.used, r.maxCalls)} aria-label={`Calls used by ${name}`} />
                {r.used >= r.maxCalls && <p className="status bad">Limit reached</p>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
