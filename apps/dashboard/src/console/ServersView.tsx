import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { ServerStatus, ServerView, StdioProposal } from '@uninvited/gateway/console-types';
import { describeError, type ConsoleApi } from './consoleApi';
import { GuidedInvitation } from './hosted/GuidedInvitation';

const STATUS_TEXT: Record<ServerStatus, string> = {
  connected: 'Connected',
  unreachable: 'Unreachable',
  policy_denied: 'Refused by policy',
  identity_changed: 'Not who you invited (identity changed)',
};

interface HeaderRow {
  key: number;
  name: string;
  envName: string;
}

function AddHttpForm({ api, onAdded, hosted }: { api: ConsoleApi; onAdded: (server: ServerView) => void; hosted: boolean }) {
  const [alias, setAlias] = useState('');
  const [url, setUrl] = useState('');
  const [rows, setRows] = useState<HeaderRow[]>([]);
  const nextKey = useRef(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const headers: Record<string, string> = {};
      for (const r of rows) if (r.name.trim() !== '') headers[r.name.trim()] = hosted ? r.envName : `env:${r.envName.trim()}`;
      const server = await api.addHttpServer({ alias: alias.trim(), url: url.trim(), headers });
      setAlias('');
      setUrl('');
      setRows([]);
      onAdded(server);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="console-form" onSubmit={submit} aria-labelledby="add-http-h">
      <h3 id="add-http-h">Add an http server</h3>
      <label>
        Server name
        <input value={alias} placeholder="e.g. support" onChange={(e) => setAlias(e.target.value)} autoComplete="off" required />
      </label>
      <label>
        URL
        <input value={url} onChange={(e) => setUrl(e.target.value)} autoComplete="off" required />
      </label>
      {rows.map((r, i) => (
        <fieldset key={r.key} className="header-row">
          <legend>Header {i + 1}</legend>
          <label>
            Header name
            <input
              value={r.name}
              onChange={(e) => setRows(rows.map((x) => (x.key === r.key ? { ...x, name: e.target.value } : x)))}
              autoComplete="off"
            />
          </label>
          <label>
            {hosted ? 'Header value' : 'Environment variable'}
            <input
              type={hosted ? 'password' : 'text'}
              value={r.envName}
              onChange={(e) => setRows(rows.map((x) => (x.key === r.key ? { ...x, envName: e.target.value } : x)))}
              autoComplete="off"
            />
          </label>
          <button type="button" className="plain-btn" onClick={() => setRows(rows.filter((x) => x.key !== r.key))}>
            Remove header {i + 1}
          </button>
        </fieldset>
      ))}
      <p className="cap">
        {hosted
          ? 'Header values are stored encrypted and never shown again.'
          : 'Header values are read from an environment variable when the gateway connects. They are never stored here.'}
      </p>
      <div className="form-actions">
        <button
          type="button"
          className="plain-btn"
          onClick={() => setRows([...rows, { key: nextKey.current++, name: '', envName: '' }])}
        >
          Add header
        </button>
        <button type="submit" className="plain-btn primary" disabled={busy}>
          Add server
        </button>
      </div>
      {error !== '' && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

function AddStdioForm({ api, onAdded }: { api: ConsoleApi; onAdded: () => void }) {
  const [alias, setAlias] = useState('');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [cwd, setCwd] = useState('');
  const [proposal, setProposal] = useState<StdioProposal | null>(null);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const propose = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const input: { alias: string; command: string; args?: string[]; cwd?: string } = {
        alias: alias.trim(),
        command: command.trim(),
      };
      const list = args.split('\n').filter((a) => a !== '');
      if (list.length > 0) input.args = list;
      if (cwd.trim() !== '') input.cwd = cwd.trim();
      setProposal(await api.proposeStdioServer(input));
      setTyped('');
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    if (proposal === null || typed !== proposal.commandLine) return;
    setError('');
    setBusy(true);
    try {
      await api.confirmStdioServer(proposal.proposalId, typed);
      setProposal(null);
      setTyped('');
      setAlias('');
      setCommand('');
      setArgs('');
      setCwd('');
      onAdded();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="console-form">
      {proposal === null ? (
        <form onSubmit={propose} aria-labelledby="add-stdio-h">
          <h3 id="add-stdio-h">Add a local command (stdio)</h3>
          <label>
            Command alias
            <input value={alias} placeholder="e.g. support" onChange={(e) => setAlias(e.target.value)} autoComplete="off" required />
          </label>
          <label>
            Command
            <input value={command} onChange={(e) => setCommand(e.target.value)} autoComplete="off" required />
          </label>
          <label>
            Arguments, one per line
            <textarea value={args} onChange={(e) => setArgs(e.target.value)} rows={3} />
          </label>
          <label>
            Working directory (optional)
            <input value={cwd} onChange={(e) => setCwd(e.target.value)} autoComplete="off" />
          </label>
          <div className="form-actions">
            <button type="submit" className="plain-btn primary" disabled={busy}>
              Review command
            </button>
          </div>
        </form>
      ) : (
        <form onSubmit={confirm} aria-labelledby="confirm-stdio-h">
          <h3 id="confirm-stdio-h">Confirm the command</h3>
          <p className="warning" role="note">
            This command runs on this machine with your user rights. Nothing has run yet. Only add a command you trust.
          </p>
          <p>
            Command line: <code>{proposal.commandLine}</code>
          </p>
          <p>
            Working directory: <code>{proposal.cwd}</code>
          </p>
          <label>
            Type the command line exactly to confirm
            <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          <div className="form-actions">
            <button type="submit" className="plain-btn primary" disabled={busy || typed !== proposal.commandLine}>
              Add command
            </button>
            <button
              type="button"
              className="plain-btn"
              onClick={() => {
                setProposal(null);
                setTyped('');
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {error !== '' && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function ServersView({
  api,
  onOpenTools,
  hosted = false,
  setup = null,
}: {
  api: ConsoleApi;
  setup?: string | null;
  onOpenTools: (alias: string) => void;
  /** Hosted workspace: no stdio form, and header values are literals. */
  hosted?: boolean;
}) {
  const [servers, setServers] = useState<ServerView[] | null>(null);
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const [guided, setGuided] = useState<ServerView | null>(null);

  const load = useCallback(async () => {
    try {
      setServers(await api.listServers());
      setError('');
    } catch (err) {
      setError(describeError(err));
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const setupServer = setup === 'demo-invitation'
    ? servers?.find((server) => server.alias === 'demo')
    : setup === 'invitation' && servers?.length === 1 ? servers[0] : undefined;

  const invitationServer = guided ?? setupServer;

  useEffect(() => {
    if (invitationServer) {
      document.getElementById('guided-invitation')?.scrollIntoView?.();
    } else if (setup === 'server' || (setup === 'invitation' && servers?.length === 0)) {
      document.getElementById('add-h')?.scrollIntoView?.();
    } else if (setup === 'invitation') {
      document.getElementById('servers-h')?.scrollIntoView?.();
    }
  }, [setup, invitationServer, servers?.length]);
  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      setError('');
    } catch (err) {
      setError(describeError(err));
    }
    await load();
  };

  return (
    <>
      <section className="card servers" aria-labelledby="servers-h">
        <h2 id="servers-h">Servers</h2>
        {setup === 'demo-invitation' && servers !== null && !setupServer && (
          <p>Add the <a href="/connect?setup=demo">demo server</a> before reviewing its invitation.</p>
        )}
        {setup === 'invitation' && (servers?.length ?? 0) > 1 && !guided && (
          <p>Choose Review invitation beside the server you want to connect.</p>
        )}
        {error !== '' && (
          <p className="notice" role="alert">
            {error}
          </p>
        )}
        {servers === null ? (
          <p className="cap">Loading servers…</p>
        ) : servers.length === 0 ? (
          <p className="cap">No servers yet. Add one below.</p>
        ) : (
          <ul className="item-list">
            {servers.map((s) => (
              <li key={s.alias} className="item">
                <h3>
                  <code>{s.alias}</code> <span className="tag">{s.transport}</span>
                </h3>
                <p>
                  Target: <code>{s.target}</code>
                </p>
                <p>
                  Headers: {s.headerNames.length === 0 ? 'none' : s.headerNames.map((h) => <code key={h}>{h} </code>)}
                </p>
                <p className={s.status === 'connected' ? 'status ok' : 'status bad'}>Status: {STATUS_TEXT[s.status]}</p>
                <div className="form-actions">
                  {hosted && (
                    <button type="button" className="plain-btn primary" onClick={() => setGuided(s)}>
                      Review invitation
                    </button>
                  )}
                  <button type="button" className="plain-btn" onClick={() => onOpenTools(s.alias)}>
                    Tools of {s.alias}
                  </button>
                  <button type="button" className="plain-btn" onClick={() => act(() => api.refreshServer(s.alias))}>
                    Refresh {s.alias}
                  </button>
                  {removing === s.alias ? (
                    <>
                      <button
                        type="button"
                        className="plain-btn danger"
                        onClick={() => {
                          setRemoving(null);
                          void act(() => api.removeServer(s.alias));
                        }}
                      >
                        Confirm remove {s.alias}
                      </button>
                      <button type="button" className="plain-btn" onClick={() => setRemoving(null)}>
                        Keep {s.alias}
                      </button>
                    </>
                  ) : (
                    <button type="button" className="plain-btn" onClick={() => setRemoving(s.alias)}>
                      Remove {s.alias}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {!hosted && <p className="cap">A running gateway applies config changes after it restarts.</p>}
      </section>
      <section className="card servers" aria-labelledby="add-h">
        <h2 id="add-h">Add your MCP server</h2>
        <AddHttpForm api={api} hosted={hosted} onAdded={(server) => {
          if (hosted) setGuided(server);
          void load();
        }} />
        {!hosted && <AddStdioForm api={api} onAdded={() => void load()} />}
      </section>
      {invitationServer && (
        <GuidedInvitation key={invitationServer.alias} api={api} server={invitationServer}
          demoSetup={setup === 'demo-invitation' && invitationServer.alias === 'demo'} />
      )}
    </>
  );
}
