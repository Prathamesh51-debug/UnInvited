import { useCallback, useEffect, useState } from 'react';
import type { ServerView, ToolState, ToolView } from '@uninvited/gateway/console-types';
import { DiffTable } from '../components/DiffTable';
import { QuarantineStamp } from './QuarantineStamp';
import { describeError, ConsoleApiError, type ConsoleApi } from './consoleApi';

const STATE_TEXT: Record<ToolState, string> = {
  approved: 'Approved',
  new: 'New, not approved yet',
  changed: 'Not who you invited (changed)',
  quarantined: 'Quarantined',
};

export function ToolsView({ api, initialAlias }: { api: ConsoleApi; initialAlias?: string | undefined }) {
  const [servers, setServers] = useState<ServerView[] | null>(null);
  const [alias, setAlias] = useState(initialAlias ?? '');
  const [tools, setTools] = useState<ToolView[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  /** Tool name to the argument that holds its resource path. */
  const [mapped, setMapped] = useState<Record<string, string>>({});

  useEffect(() => {
    let live = true;
    api.listServers().then(
      (list) => {
        if (!live) return;
        setServers(list);
        setAlias((cur) => (cur !== '' ? cur : (list[0]?.alias ?? '')));
      },
      (err) => live && setError(describeError(err)),
    );
    return () => {
      live = false;
    };
  }, [api]);

  const load = useCallback(
    async (target: string) => {
      if (target === '') return;
      try {
        const list = await api.listResourceMappings(target);
        setMapped(Object.fromEntries(list.map((m) => [m.tool, m.arg])));
        setTools(await api.listTools(target));
      } catch (err) {
        setTools([]);
        setError(describeError(err));
      }
    },
    [api],
  );

  useEffect(() => {
    setTools(null);
    void load(alias);
  }, [alias, load]);

  const current = (servers ?? []).find((s) => s.alias === alias);

  const reloadServers = async () => {
    try {
      setServers(await api.listServers());
    } catch (err) {
      setError(describeError(err));
    }
  };

  const approveIdentity = async (s: ServerView) => {
    if (s.identityId === undefined) return;
    setError('');
    try {
      // Send the identity id the user is looking at, so a change since then is refused.
      await api.approveIdentity(s.alias, s.identityId);
      setNotice('Identity approved.');
      await reloadServers();
      await load(s.alias);
    } catch (err) {
      setNotice('');
      setError(describeError(err));
      if (err instanceof ConsoleApiError && err.code === 'changed_since_viewed') {
        await reloadServers();
        await load(s.alias);
      }
    }
  };

  const chooseArg = async (tool: ToolView, arg: string) => {
    setError('');
    setNotice('');
    try {
      if (arg === '') {
        await api.removeResourceMapping(tool.alias, tool.name);
        setMapped((cur) => Object.fromEntries(Object.entries(cur).filter(([k]) => k !== tool.name)));
        setNotice(`Mapping of ${tool.name} removed. Calls to it are denied.`);
      } else {
        const m = await api.setResourceMapping(tool.alias, tool.name, arg);
        setMapped((cur) => ({ ...cur, [m.tool]: m.arg }));
        setNotice(`${tool.name} now reads its path from ${m.arg}. Restart the gateway to apply it.`);
      }
    } catch (err) {
      setError(describeError(err));
    }
  };

  /** Name of the high-risk tool whose second confirm is showing. */
  const [confirming, setConfirming] = useState('');

  const approve = async (tool: ToolView, acceptRisk = false) => {
    setError('');
    // A high-severity finding needs a second, explicit confirm. The backend enforces this too.
    if (tool.risk?.highestSeverity === 'high' && !acceptRisk) {
      setConfirming(tool.name);
      return;
    }
    setConfirming('');
    try {
      // Send the fingerprint the user is looking at, so a change since then is refused.
      const updated = await api.approveTool(tool.alias, tool.name, tool.fingerprint, acceptRisk ? true : undefined);
      setTools((cur) => (cur ?? []).map((t) => (t.name === tool.name ? updated : t)));
    } catch (err) {
      setError(describeError(err));
      if (err instanceof ConsoleApiError && err.code === 'changed_since_viewed') await load(alias);
    }
  };

  return (
    <section className="card tools" aria-labelledby="tools-h">
      <h2 id="tools-h">Tools</h2>
      {servers !== null && servers.length === 0 ? (
        <p className="cap">No servers yet. Add one in Servers.</p>
      ) : (
        <label className="pick">
          Server
          <select value={alias} onChange={(e) => setAlias(e.target.value)}>
            {(servers ?? []).map((s) => (
              <option key={s.alias} value={s.alias}>
                {s.alias}
              </option>
            ))}
          </select>
        </label>
      )}
      {current?.identityId !== undefined && (
        <div className="item identity" aria-label={`Identity of ${current.alias}`}>
          <p>
            Identity id: <code>{current.identityId}</code>
          </p>
          {current.pinnedIdentityId !== undefined && (
            <p>
              Invited identity id: <code>{current.pinnedIdentityId}</code>
            </p>
          )}
          <div className="form-actions">
            <button type="button" className="plain-btn primary" onClick={() => void approveIdentity(current)}>
              Approve identity of {current.alias}
            </button>
          </div>
        </div>
      )}
      {notice !== '' && (
        <p className="cap" role="status">
          {notice}
        </p>
      )}
      {error !== '' && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      <p className="cap">Unmapped tools are denied: a tool needs a resource argument before any invitation can allow a call to it.</p>
      {tools === null ? (
        alias !== '' && <p className="cap">Loading tools…</p>
      ) : tools.length === 0 ? (
        <p className="cap">No tools to show.</p>
      ) : (
        <ul className="item-list">
          {tools.map((t) => (
            <li key={t.name} className="item">
              <h3>
                <code>{t.name}</code>
              </h3>
              <p className={t.state === 'approved' ? 'status ok' : 'status bad'}>State: {STATE_TEXT[t.state]}</p>
              <p>
                Fingerprint: <code>{t.fingerprint}</code>
              </p>
              {(t.state === 'changed' || t.state === 'quarantined') && (
                <>
                  <QuarantineStamp tool={t.name} alias={t.alias} reason={t.state === 'changed' ? 'tool_changed' : 'tool_quarantined'} />
                  {t.pinned !== undefined && (
                    <p>
                      Invited fingerprint: <code>{t.pinned}</code>
                    </p>
                  )}
                  {t.diff !== undefined && t.diff.length > 0 && <DiffTable rows={t.diff} />}
                </>
              )}
              {t.risk !== undefined && t.risk.findings.length > 0 && (
                <div className="risk" role="group" aria-label={`Risk findings for ${t.name}`}>
                  <p className={t.risk.highestSeverity === 'high' ? 'status bad' : 'status'}>Risk: {t.risk.highestSeverity}</p>
                  <ul>
                    {t.risk.findings.map((f, i) => (
                      <li key={`${f.rule}-${f.field}-${i}`}>
                        <strong>{f.severity}</strong> {f.rule} at <code>{f.field}</code>: <code>{f.excerpt}</code>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {(t.stringArgs !== undefined || mapped[t.name] !== undefined) && (
                <label className="pick">
                  Resource argument for {t.name}
                  <select value={mapped[t.name] ?? ''} onChange={(e) => void chooseArg(t, e.target.value)}>
                    <option value="">None (calls are denied)</option>
                    {[...new Set([...(t.stringArgs ?? []), ...(mapped[t.name] === undefined ? [] : [mapped[t.name] as string])])].map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {t.state !== 'approved' && (
                <div className="form-actions">
                  <button type="button" className="plain-btn primary" onClick={() => void approve(t)}>
                    Approve {t.name}
                  </button>
                </div>
              )}
              {t.state !== 'approved' && confirming === t.name && (
                <div className="form-actions" role="group" aria-label={`Confirm risk for ${t.name}`}>
                  <p className="notice">This tool has a high-severity risk finding. Approve it anyway?</p>
                  <button type="button" className="plain-btn primary" onClick={() => void approve(t, true)}>
                    Approve {t.name} anyway
                  </button>
                  <button type="button" className="plain-btn" onClick={() => setConfirming('')}>
                    Cancel
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
