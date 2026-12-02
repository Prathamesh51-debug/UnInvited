import { useCallback, useEffect, useState } from 'react';
import type { ConnectEntries, WorkspaceInfo } from '@uninvited/gateway/console-types';
import { ConnectEntriesPanel, CopyButton } from '../ConnectView';
import { describeError, type ConsoleApi } from '../consoleApi';
import { describeHostedError, type DemoApi } from './hostedApi';

/** The demo server: add it, and flip the changeling so the next call shows "Not who you invited". */
function DemoControls({
  info,
  demo,
  onChanged,
}: {
  info: WorkspaceInfo;
  demo: DemoApi;
  onChanged: () => Promise<void>;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const state = info.hosted?.demo ?? { present: false, changed: false };

  const run = async (action: () => Promise<void>) => {
    setError('');
    setBusy(true);
    try {
      await action();
      await onChanged();
    } catch (err) {
      setError(describeHostedError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="item">
      <h3>Demo server</h3>
      <p>
        The demo server is a small built-in file server that runs inside this service. Add it to try UnInvited without
        a server of your own.
      </p>
      {!state.present ? (
        <div className="form-actions">
          <button type="button" className="plain-btn primary" disabled={busy} onClick={() => void run(() => demo.addDemo())}>
            Add demo server
          </button>
        </div>
      ) : (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={state.changed}
              disabled={busy}
              onChange={(e) => void run(() => demo.setChangeling(e.target.checked))}
            />
            Changeling: change the demo tool
          </label>
          <p className="cap">
            Approve the demo tools first. Then turn this on: the demo server swaps a tool for a changed copy, and your
            next call is refused with &quot;Not who you invited&quot; because the tool no longer matches what you approved.
            Turn it off to go back to the approved tool.
          </p>
        </>
      )}
      {error !== '' && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The personal gateway URL, the Kiro mcp.json entry, and the demo controls. */
export function GatewayPanel({ api, demo, onCopied }: { api: ConsoleApi; demo?: DemoApi | undefined; onCopied?: (() => void) | undefined }) {
  const [info, setInfo] = useState<WorkspaceInfo | null>(null);
  const [entries, setEntries] = useState<ConnectEntries | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [i, e] = await Promise.all([api.info(), api.connectEntries()]);
      setInfo(i);
      setEntries(e);
      setError('');
    } catch (err) {
      setError(describeError(err));
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const url = info?.hosted?.gatewayUrl;

  return (
    <section className="card servers" aria-labelledby="gateway-h">
      <h2 id="gateway-h">Your gateway</h2>
      <p>
        Point your agent at your personal gateway URL. Every call through it is checked against the tools you approved
        and the invitation it carries.
      </p>
      {error !== '' && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      {url !== undefined && (
        <div className="item">
          <h3>Gateway URL</h3>
          <label htmlFor="gateway-url" className="pick">
            Gateway URL
          </label>
          <input id="gateway-url" className="entry-text" readOnly value={url} spellCheck={false} />
          <div className="form-actions">
            <CopyButton text={url} label="Copy gateway URL" />
          </div>
        </div>
      )}
      {entries !== null && (
        <>
          <ConnectEntriesPanel entries={entries} onCopied={onCopied} />
          <p className="cap">
            Replace <code>&lt;invitation&gt;</code> with an invitation from the Invitations view. UnInvited never writes{' '}
            <code>.kiro/settings/</code>, so you paste this entry into your Kiro <code>mcp.json</code> yourself.
          </p>
        </>
      )}
      {info !== null && demo !== undefined && <DemoControls info={info} demo={demo} onChanged={load} />}
    </section>
  );
}
