import { useState } from 'react';
import { describeHostedError, HOSTED_ROUTES, type HostedApi } from './hostedApi';
import { EnterKeyForm } from './KeyForms';

/** Signed-out page: create a workspace, enter a key, or watch the scripted demo. */
export function Landing({
  api,
  onCreated,
  onAccepted,
  note,
  tracker = false,
}: {
  api: HostedApi;
  /** Show the tracker link; true only when the status reports configured tracker servers. */
  tracker?: boolean;
  onCreated: (created: { id: string; key: string }) => void;
  onAccepted: (key: string) => void;
  note?: string;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setError('');
    setBusy(true);
    try {
      onCreated(await api.createWorkspace());
    } catch (err) {
      setError(describeHostedError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="app page console">
      <header className="top">
        <div className="title">
          <h1>UnInvited</h1>
          <p className="sub tagline">A gateway that checks every tool call before an agent can run it.</p>
        </div>
      </header>
      <main className="console-main">
        <section className="card servers" aria-labelledby="start-h">
          <h2 id="start-h">Get started</h2>
          <p>
            Make a workspace in one click. There is no sign-up: you get a key, and the key is your login. Add a remote
            MCP server or the built-in demo server, approve its tools, and hand your agents narrow invitations.
          </p>
          <div className="form-actions">
            <button type="button" className="plain-btn primary" disabled={busy} onClick={() => void create()}>
              Create workspace
            </button>
            <a className="plain-btn" href={HOSTED_ROUTES.watch}>
              Watch the demo
            </a>
            {tracker && (
              <a className="plain-btn" href={HOSTED_ROUTES.tracker}>
                Tool change tracker
              </a>
            )}
          </div>
          {error !== '' && (
            <p className="notice" role="alert">
              {error}
            </p>
          )}
        </section>
        <section className="card tools">
          <EnterKeyForm api={api} onAccepted={onAccepted} {...(note !== undefined ? { note } : {})} />
        </section>
      </main>
    </div>
  );
}
