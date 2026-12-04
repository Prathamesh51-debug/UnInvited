import { useEffect, useState, type FormEvent } from 'react';
import type { ServerView, ToolView } from '@uninvited/gateway/console-types';
import { CopyButton } from '../ConnectView';
import { describeError, type ConsoleApi } from '../consoleApi';

const FILE_READERS = new Set(['read_file', 'read_text_file']);

export function GuidedInvitation({ api, server, demoSetup = false }: {
  api: ConsoleApi;
  server: ServerView;
  demoSetup?: boolean;
}) {
  const [tools, setTools] = useState<ToolView[] | null>(null);
  const [selected, setSelected] = useState('');
  const [path, setPath] = useState(demoSetup ? '/builds/checkout/build.log' : '');
  const [argument, setArgument] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [entry, setEntry] = useState('');

  useEffect(() => {
    let active = true;
    api.listTools(server.alias).then((list) => {
      if (!active) return;
      const readers = list.filter((tool) =>
        FILE_READERS.has(tool.name) && (tool.state === 'approved' || tool.state === 'new') &&
        tool.risk === undefined && (tool.stringArgs?.length ?? 0) > 0,
      );
      setTools(readers);
      if (readers.length === 1 && readers[0]) {
        setSelected(readers[0].name);
        setArgument(readers[0].stringArgs?.includes('path') ? 'path' : readers[0].stringArgs?.length === 1 ? readers[0].stringArgs[0]! : '');
      }
    }, (err: unknown) => {
      if (active) setError(describeError(err));
    });
    return () => { active = false; };
  }, [api, server.alias]);

  const tool = tools?.find((item) => item.name === selected);
  const file = path.trim();

  async function create(event: FormEvent) {
    event.preventDefault();
    if (busy || !tool || !tool.stringArgs?.includes(argument) || !server.identityId) return;
    if (!/^\/(?:[^/\\]+\/)*[^/\\]+$/.test(file) || file.split('/').some((part) => part === '.' || part === '..')) {
      setError('Enter one absolute file path, such as /reports/build.log.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const [entries, current, mappings] = await Promise.all([
        api.connectEntries(), api.listTools(server.alias), api.listResourceMappings(server.alias),
      ]);
      const live = current.find((item) => item.name === tool.name);
      if (!live || live.fingerprint !== tool.fingerprint || live.risk !== undefined ||
          (live.state !== 'approved' && live.state !== 'new')) {
        setError('The tool changed or needs review. Reopen this setup before approving it.');
        return;
      }
      const mapping = mappings.find((item) => item.tool === tool.name);
      if (mapping && mapping.arg !== argument) {
        setError('This tool already uses a different resource field. Review it under More → Tools.');
        return;
      }
      if (!entries.http.json.includes('<invitation>')) {
        setError('Connection settings are unavailable.');
        return;
      }
      await api.approveIdentity(server.alias, server.identityId);
      if (live.state !== 'approved') await api.approveTool(server.alias, tool.name, tool.fingerprint);
      if (!mapping) await api.setResourceMapping(server.alias, tool.name, argument);
      const toolKey = server.alias + '__' + tool.name;
      const invitation = await api.createInvitation({
        label: 'Read one file on ' + server.alias,
        tools: [toolKey],
        prefixes: [file.slice(0, file.lastIndexOf('/') + 1)],
        args: [{ arg: argument, oneOf: [file] }],
        expires: '1h',
        fingerprints: { [toolKey]: tool.fingerprint },
      });
      setEntry(entries.http.json.replaceAll('<invitation>', invitation.token));
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="guided-invitation" className="card servers" aria-label="Review invitation">
      <h2>Review invitation</h2>
      {entry ? (
        <>
          <p>Your invitation is ready. It covers one tool and one file for one hour.</p>
                    <CopyButton label="Copy connection settings" text={entry} />
          <p><a href="/setup-guide.html#connect-client">Next: connect your AI agent</a></p>
          <details>
            <summary>Show connection settings</summary>
            <textarea className="entry-text" aria-label="Connection settings JSON" readOnly value={entry} />
          </details>
        </>
      ) : (
        <>
          {tools === null && !error && <p>Checking available tools…</p>}
          {tools?.length === 0 && <p>No file reader qualifies for guided setup. Review the server under More → Tools.</p>}
          {!server.identityId && <p>The server identity could not be verified. Refresh it in Servers before issuing an invitation.</p>}
          {tools && tools.length > 0 && server.identityId && (
            <form className="console-form" onSubmit={(event) => void create(event)}>
              <p>Choose the tool and the exact file it may read. The invitation expires after one hour.</p>
              {tools.length > 1 && (
                <label>
                  File reader
                  <select value={selected} required disabled={busy} onChange={(event) => {
                    const next = tools.find((item) => item.name === event.target.value);
                    setSelected(event.target.value);
                    setArgument(next?.stringArgs?.includes('path') ? 'path' : next?.stringArgs?.length === 1 ? next.stringArgs[0]! : '');
                  }}>
                    <option value="">Choose a reader</option>
                    {tools.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
                  </select>
                </label>
              )}
              {tool && <p>Tool: <code>{tool.name}</code>{argument && <> · File field: <code>{argument}</code></>}</p>}
              {tool && (tool.stringArgs?.length ?? 0) > 1 && (
                <label>
                  Which field contains the file path?
                  <select value={argument} required disabled={busy} onChange={(event) => setArgument(event.target.value)}>
                    <option value="">Choose the file field</option>
                    {tool.stringArgs?.map((arg) => <option key={arg} value={arg}>{arg}</option>)}
                  </select>
                </label>
              )}
              <label>
                File to allow
                <input value={path} onChange={(event) => setPath(event.target.value)} placeholder="/reports/build.log" disabled={busy} required />
              </label>
              <button className="plain-btn primary" type="submit" disabled={busy || !tool || !argument}>
                {busy ? 'Creating invitation…' : 'Approve and create invitation'}
              </button>
            </form>
          )}
        </>
      )}
      {error && <p className="notice" role="alert">{error}</p>}
    </section>
  );
}
