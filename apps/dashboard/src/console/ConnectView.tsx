import { useEffect, useState } from 'react';
import type { ConnectEntries, McpEntry } from '@uninvited/gateway/console-types';
import { describeError, type ConsoleApi } from './consoleApi';

const PLACEHOLDER = '<invitation>';

/** Copies text. Reports false when the browser refuses or has no clipboard. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [note, setNote] = useState('');
  return (
    <>
      <button
        type="button"
        className="plain-btn"
        onClick={() => {
          void copyText(text).then((ok) => setNote(ok ? 'Copied.' : 'Copy failed. Select the text and copy it by hand.'));
        }}
      >
        {label}
      </button>
      <span role="status" className="cap">
        {note}
      </span>
    </>
  );
}

function EntryBlock({ entry, kind, token }: { entry: McpEntry; kind: string; token?: string }) {
  // The fill happens here, in browser memory only. The server only ever sends the placeholder.
  const json = token === undefined ? entry.json : entry.json.split(PLACEHOLDER).join(token);
  const textId = `entry-${kind}`;
  return (
    <div className="item">
      <h3>
        {kind} entry <code>{entry.name}</code>
      </h3>
      <label htmlFor={textId} className="pick">
        {kind} entry JSON
      </label>
      <textarea id={textId} className="entry-text" readOnly rows={8} value={json} spellCheck={false} />
      <div className="form-actions">
        <CopyButton text={json} label={`Copy ${kind} entry`} />
      </div>
    </div>
  );
}

/** The two entries. With `token`, the placeholder is replaced in memory for display and copying. */
export function ConnectEntriesPanel({ entries, token }: { entries: ConnectEntries; token?: string }) {
  return (
    <>
      {entries.stdio !== undefined && <EntryBlock entry={entries.stdio} kind="stdio" {...(token === undefined ? {} : { token })} />}
      <EntryBlock entry={entries.http} kind="http" {...(token === undefined ? {} : { token })} />
    </>
  );
}

export function ConnectView({ api }: { api: ConsoleApi }) {
  const [entries, setEntries] = useState<ConnectEntries | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    api.connectEntries().then(
      (e) => live && setEntries(e),
      (err: unknown) => live && setError(describeError(err)),
    );
    return () => {
      live = false;
    };
  }, [api]);

  return (
    <section className="card servers" aria-labelledby="connect-h">
      <h2 id="connect-h">Connect to Kiro</h2>
      <p>
        Paste one entry into your Kiro <code>mcp.json</code>. The console never writes <code>.kiro/settings/</code>, so
        you paste it yourself.
      </p>
      <p className="cap">
        The entries show <code>{PLACEHOLDER}</code> where the invitation goes. Create an invitation in the Invitations view
        and replace the placeholder by hand.
      </p>
      {error !== '' && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      {entries === null ? error === '' && <p className="cap">Loading entries…</p> : <ConnectEntriesPanel entries={entries} />}
    </section>
  );
}
