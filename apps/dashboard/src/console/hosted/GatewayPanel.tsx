import { useCallback, useEffect, useRef, useState } from 'react';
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
  // The value the user just picked, shown until the update and its reload settle. Without it the controlled
  // checkbox snaps back to the old info value for the whole PUT + reload round trip (bug B4).
  const [pending, setPending] = useState<boolean | null>(null);
  const state = info.hosted?.demo ?? { available: false, present: false, changed: false };

  const run = async (action: () => Promise<void>) => {
    setError('');
    setBusy(true);
    try {
      await action();
      await onChanged();
    } catch (err) {
      setError(describeHostedError(err));
    } finally {
      setPending(null);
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
          <p><a href="/connect?setup=demo-invitation">Review demo invitation</a></p>
          <label className="check">
            <input
              type="checkbox"
              checked={pending ?? state.changed}
              disabled={busy}
              onChange={(e) => {
                const next = e.target.checked;
                setPending(next);
                void run(() => demo.setChangeling(next));
              }}
            />
            Changeling: change the demo tool
          </label>
          <p className="cap">
            Approve the demo tools first. Then turn this on: the demo server swaps a tool for a changed copy, and your
            next call is refused with &quot;Not who you invited&quot; because the tool no longer matches what you approved.
            Re-approve the tool in the Tools view to clear the quarantine.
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
export function GatewayPanel({ api, demo, onCopied, showDemoFirst = false }: {
  api: ConsoleApi;
  demo?: DemoApi | undefined;
  onCopied?: (() => void) | undefined;
  showDemoFirst?: boolean;
}) {
  const [info, setInfo] = useState<WorkspaceInfo | null>(null);
  const [entries, setEntries] = useState<ConnectEntries | null>(null);
  const [error, setError] = useState('');

  // Each load takes a ticket. Only the newest ticket may write state, so a slow load that started
  // before a Changeling update cannot land afterwards and put the old changed value back.
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const [i, e] = await Promise.all([api.info(), api.connectEntries()]);
      if (seq !== loadSeq.current) return;
      setInfo(i);
      setEntries(e);
      setError('');
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setError(describeError(err));
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const url = info?.hosted?.gatewayUrl;
  const demoControls = info !== null && demo !== undefined
    ? <DemoControls info={info} demo={demo} onChanged={load} />
    : null;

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
      {showDemoFirst && demoControls}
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
      {!showDemoFirst && demoControls}
    </section>
  );
}
