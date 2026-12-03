import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { ConnectEntries, CreateInvitation, InvitationView, NarrowInvitation } from '@uninvited/gateway/console-types';
import { ConnectEntriesPanel, CopyButton } from './ConnectView';
import { describeError, type ConsoleApi } from './consoleApi';

const lines = (text: string): string[] => text.split('\n').map((l) => l.trim()).filter((l) => l !== '');

const STATUS_TEXT = { active: 'Active', expired: 'Expired', revoked: 'Revoked' } as const;

/**
 * Shows the token once. The text lives only in the `token` prop of this dialog, which the parent
 * holds in React state and drops on close. Nothing here writes it to storage, a URL, or a cookie.
 */
function CreationDialog({
  api,
  token,
  kept,
  onClose,
}: {
  api: ConsoleApi;
  token: string;
  kept: boolean;
  onClose: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [entries, setEntries] = useState<ConnectEntries | null>(null);

  useEffect(() => {
    heading.current?.focus();
    let live = true;
    api.connectEntries().then(
      (e) => live && setEntries(e),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="created-h"
      className="dialog"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <h3 id="created-h" tabIndex={-1} ref={heading}>
        Invitation created
      </h3>
      <p className="warning" role="note">
        This is the only time the invitation text is shown. Copy it now. Anyone who has it can use it until it expires or
        you revoke it.
      </p>
      {kept && <p className="cap">You chose to keep this token, so a copy is saved in a file only you can read.</p>}
      <label htmlFor="created-token" className="pick">
        Invitation text
      </label>
      <textarea id="created-token" className="entry-text" readOnly rows={5} value={token} spellCheck={false} />
      <div className="form-actions">
        <CopyButton text={token} label="Copy invitation" />
      </div>
      {entries !== null && (
        <details>
          <summary>Connect entries with this invitation filled in</summary>
          <p className="cap">Filled in your browser only. Nothing is sent or saved.</p>
          <ConnectEntriesPanel entries={entries} token={token} />
        </details>
      )}
      <div className="form-actions">
        <button type="button" className="plain-btn primary" onClick={onClose}>
          Close and forget the invitation
        </button>
      </div>
    </div>
  );
}

function CreateForm({
  api,
  hosted,
  onCreated,
}: {
  api: ConsoleApi;
  hosted: boolean;
  onCreated: (token: string, kept: boolean) => void;
}) {
  const [label, setLabel] = useState('');
  const [tools, setTools] = useState('');
  const [prefixes, setPrefixes] = useState('');
  const [expires, setExpires] = useState('1h');
  const [windowText, setWindowText] = useState('');
  const [maxCalls, setMaxCalls] = useState('');
  const [once, setOnce] = useState(false);
  const [keep, setKeep] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const input: CreateInvitation = {
        label: label.trim(),
        tools: lines(tools),
        prefixes: lines(prefixes),
        expires: expires.trim(),
      };
      if (windowText.trim() !== '') input.window = windowText.trim();
      if (maxCalls.trim() !== '') input.maxCalls = Number(maxCalls);
      if (once) input.once = true;
      if (keep && !hosted) input.keepToken = true;
      const created = await api.createInvitation(input);
      setLabel('');
      setTools('');
      setPrefixes('');
      setWindowText('');
      setMaxCalls('');
      setOnce(false);
      setKeep(false);
      onCreated(created.token, created.view.tokenKept);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="console-form" onSubmit={submit} aria-labelledby="create-h">
      <h3 id="create-h">Create an invitation</h3>
      <label>
        Label
        <input value={label} onChange={(e) => setLabel(e.target.value)} autoComplete="off" required />
      </label>
      <label>
        Tools, one per line (alias/tool or alias__tool)
        <textarea value={tools} onChange={(e) => setTools(e.target.value)} rows={3} spellCheck={false} />
      </label>
      <label>
        Path prefixes, one per line
        <textarea value={prefixes} onChange={(e) => setPrefixes(e.target.value)} rows={3} spellCheck={false} />
      </label>
      <label>
        Expires in
        <input value={expires} onChange={(e) => setExpires(e.target.value)} autoComplete="off" required />
      </label>
      <label>
        UTC time window (optional, HH:MM-HH:MM)
        <input value={windowText} onChange={(e) => setWindowText(e.target.value)} autoComplete="off" />
      </label>
      <label>
        Call limit (optional)
        <input
          value={maxCalls}
          onChange={(e) => setMaxCalls(e.target.value)}
          type="number"
          min={1}
          step={1}
          inputMode="numeric"
        />
      </label>
      <label className="check">
        <input type="checkbox" checked={once} onChange={(e) => setOnce(e.target.checked)} />
        Single use
      </label>
      {!hosted && (
        <label className="check">
          <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
          Keep this token (saves a copy on this machine so the console can narrow it later)
        </label>
      )}
      <div className="form-actions">
        <button type="submit" className="plain-btn primary" disabled={busy}>
          Create invitation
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

function NarrowForm({
  api,
  invitations,
  hosted,
  onCreated,
}: {
  api: ConsoleApi;
  invitations: InvitationView[];
  hosted: boolean;
  onCreated: (token: string, kept: boolean) => void;
}) {
  const [parentId, setParentId] = useState('');
  const [parentToken, setParentToken] = useState('');
  const [label, setLabel] = useState('');
  const [tools, setTools] = useState('');
  const [prefixes, setPrefixes] = useState('');
  const [expires, setExpires] = useState('');
  const [maxCalls, setMaxCalls] = useState('');
  const [keep, setKeep] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const parent = invitations.find((i) => i.id === parentId);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (parent === undefined) return;
    setError('');
    setBusy(true);
    try {
      const input: NarrowInvitation = { parentId: parent.id, label: label.trim() };
      if (!parent.tokenKept) input.token = parentToken.trim();
      const t = lines(tools);
      const p = lines(prefixes);
      if (t.length > 0) input.tools = t;
      if (p.length > 0) input.prefixes = p;
      if (expires.trim() !== '') input.expires = expires.trim();
      if (maxCalls.trim() !== '') input.maxCalls = Number(maxCalls);
      if (keep && !hosted) input.keepToken = true;
      const created = await api.narrowInvitation(input);
      setParentToken('');
      setLabel('');
      setTools('');
      setPrefixes('');
      setExpires('');
      setMaxCalls('');
      setKeep(false);
      onCreated(created.token, created.view.tokenKept);
    } catch (err) {
      setParentToken('');
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="console-form" onSubmit={submit} aria-labelledby="narrow-h">
      <h3 id="narrow-h">Narrow an invitation</h3>
      <p className="cap">A narrowed invitation can only allow less than its parent.</p>
      <label>
        Parent invitation
        <select value={parentId} onChange={(e) => setParentId(e.target.value)} required>
          <option value="">Choose one</option>
          {invitations
            .filter((i) => i.status === 'active')
            .map((i) => (
              <option key={i.id} value={i.id}>
                {i.label}
              </option>
            ))}
        </select>
      </label>
      {parent !== undefined && !parent.tokenKept && (
        <label>
          Parent invitation text (not kept, so paste it)
          <input
            type="password"
            value={parentToken}
            onChange={(e) => setParentToken(e.target.value)}
            autoComplete="off"
            required
          />
        </label>
      )}
      <label>
        Label for the narrowed invitation
        <input value={label} onChange={(e) => setLabel(e.target.value)} autoComplete="off" required />
      </label>
      <label>
        Fewer tools, one per line (optional)
        <textarea value={tools} onChange={(e) => setTools(e.target.value)} rows={2} spellCheck={false} />
      </label>
      <label>
        Narrower path prefixes, one per line (optional)
        <textarea value={prefixes} onChange={(e) => setPrefixes(e.target.value)} rows={2} spellCheck={false} />
      </label>
      <label>
        Earlier expiry (optional)
        <input value={expires} onChange={(e) => setExpires(e.target.value)} autoComplete="off" />
      </label>
      <label>
        Lower call limit (optional)
        <input value={maxCalls} onChange={(e) => setMaxCalls(e.target.value)} type="number" min={1} step={1} />
      </label>
      {!hosted && (
        <label className="check">
          <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
          Keep this token (saves a copy on this machine)
        </label>
      )}
      <div className="form-actions">
        <button type="submit" className="plain-btn primary" disabled={busy || parent === undefined}>
          Narrow invitation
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

export function InvitationsView({ api, hosted = false }: { api: ConsoleApi; hosted?: boolean }) {
  const [list, setList] = useState<InvitationView[] | null>(null);
  const [error, setError] = useState('');
  const [revoking, setRevoking] = useState<string | null>(null);
  // The one place token text is held. Cleared on close and when this view unmounts.
  const [created, setCreated] = useState<{ token: string; kept: boolean } | null>(null);

  const load = useCallback(async () => {
    try {
      setList(await api.listInvitations());
      setError('');
    } catch (err) {
      setError(describeError(err));
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const done = (token: string, kept: boolean) => {
    setCreated({ token, kept });
    void load();
  };

  const revoke = async (id: string) => {
    setRevoking(null);
    try {
      await api.revokeInvitation(id);
    } catch (err) {
      setError(describeError(err));
    }
    await load();
  };

  return (
    <>
      <section className="card servers" aria-labelledby="inv-h">
        <h2 id="inv-h">Invitations</h2>
        {created !== null && (
          <CreationDialog api={api} token={created.token} kept={created.kept} onClose={() => setCreated(null)} />
        )}
        {error !== '' && (
          <p className="notice" role="alert">
            {error}
          </p>
        )}
        {list === null ? (
          <p className="cap">Loading invitations…</p>
        ) : list.length === 0 ? (
          <p className="cap">No invitations yet. Create one below.</p>
        ) : (
          <ul className="item-list">
            {list.map((i) => (
              <li key={i.id} className="item">
                <h3>{i.label}</h3>
                <p className={i.status === 'active' ? 'status ok' : 'status bad'}>Status: {STATUS_TEXT[i.status]}</p>
                <p>Expires: {i.expiresAt}</p>
                <p>Tools: {i.tools.length === 0 ? 'any' : i.tools.join(', ')}</p>
                <p>Paths: {i.prefixes.length === 0 ? 'any' : i.prefixes.join(', ')}</p>
                {i.rules.maxCalls !== undefined && <p>Call limit: {i.rules.maxCalls}</p>}
                {i.parentId !== undefined && <p className="cap">Narrowed from another invitation.</p>}
                <p className="cap">{i.tokenKept ? 'Token kept on this machine.' : 'Token not kept.'}</p>
                {i.status === 'active' &&
                  (revoking === i.id ? (
                    <div className="form-actions">
                      <button type="button" className="plain-btn danger" onClick={() => void revoke(i.id)}>
                        Confirm revoke {i.label}
                      </button>
                      <button type="button" className="plain-btn" onClick={() => setRevoking(null)}>
                        Keep {i.label}
                      </button>
                    </div>
                  ) : (
                    <div className="form-actions">
                      <button type="button" className="plain-btn" onClick={() => setRevoking(i.id)}>
                        Revoke {i.label}
                      </button>
                    </div>
                  ))}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="card servers" aria-labelledby="inv-new-h">
        <h2 id="inv-new-h">New invitation</h2>
        <CreateForm api={api} hosted={hosted} onCreated={done} />
        <NarrowForm api={api} invitations={list ?? []} hosted={hosted} onCreated={done} />
      </section>
    </>
  );
}
