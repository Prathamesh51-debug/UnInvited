import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CopyButton } from '../ConnectView';
import { describeHostedError, type HostedApi } from './hostedApi';

/**
 * Shows a workspace key once. The text lives only in the `secret` prop, which the parent holds in
 * state and drops on close. After close nothing in the DOM holds it.
 */
export function KeyReveal({
  secret,
  title,
  onDone,
}: {
  secret: string;
  title: string;
  onDone: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="key-h" className="dialog">
      <h2 id="key-h" tabIndex={-1} ref={heading}>
        {title}
      </h2>
      <p className="warning" role="note">
        This is the only time the key is shown. Copy it now and keep it safe. Anyone who has it can use this workspace,
        and nobody can recover it for you. This browser also keeps a copy so you stay signed in.
      </p>
      <label htmlFor="workspace-key" className="pick">
        Workspace key
      </label>
      <textarea id="workspace-key" className="entry-text" readOnly rows={3} value={secret} spellCheck={false} />
      <div className="form-actions">
        <CopyButton text={secret} label="Copy key" />
        <button type="button" className="plain-btn primary" onClick={onDone}>
          I saved my key
        </button>
      </div>
    </div>
  );
}

/** "Enter existing key": checks the key with the server before it is stored. */
export function EnterKeyForm({
  api,
  onAccepted,
  note,
}: {
  api: HostedApi;
  onAccepted: (key: string) => void;
  note?: string;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const key = text.trim();
    if (key === '') return;
    setError('');
    setBusy(true);
    try {
      if (await api.checkKey(key)) {
        setText('');
        onAccepted(key);
      } else {
        setError('That key was not accepted. Check it and try again.');
      }
    } catch (err) {
      setError(describeHostedError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="console-form" onSubmit={submit} aria-labelledby="enter-key-h">
      <h2 id="enter-key-h">Enter an existing key</h2>
      {note !== undefined && <p className="cap">{note}</p>}
      <label>
        Workspace key
        <input
          type="password"
          value={text}
          onChange={(e) => setText(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          required
        />
      </label>
      <div className="form-actions">
        <button type="submit" className="plain-btn" disabled={busy}>
          Use this key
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

type Pending = 'forget' | 'rotate' | null;

/** Forget this device's copy of the key, or rotate it. Both ask for a second click. */
export function KeyControls({
  api,
  workspaceKey,
  onForget,
  onRotated,
}: {
  api: HostedApi;
  workspaceKey: string;
  onForget: () => void;
  onRotated: (newKey: string) => void;
}) {
  const [pending, setPending] = useState<Pending>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const rotate = async () => {
    setError('');
    setBusy(true);
    try {
      const next = await api.rotateKey(workspaceKey);
      setPending(null);
      onRotated(next);
    } catch (err) {
      setError(describeHostedError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="key-controls" role="group" aria-label="Key management">
      {pending === null && (
        <div className="form-actions">
          <button type="button" className="plain-btn" onClick={() => setPending('rotate')}>
            Rotate key
          </button>
          <button type="button" className="plain-btn" onClick={() => setPending('forget')}>
            Forget key on this device
          </button>
        </div>
      )}
      {pending === 'forget' && (
        <div>
          <p className="warning" role="note">
            This removes the key from this browser. The workspace stays on the server, but you can only get back in if
            you saved the key somewhere else.
          </p>
          <div className="form-actions">
            <button type="button" className="plain-btn danger" onClick={onForget}>
              Confirm forget key
            </button>
            <button type="button" className="plain-btn" onClick={() => setPending(null)}>
              Keep key
            </button>
          </div>
        </div>
      )}
      {pending === 'rotate' && (
        <div>
          <p className="warning" role="note">
            Rotating makes a new key and stops the current one from working at once, on every device.
          </p>
          <div className="form-actions">
            <button type="button" className="plain-btn danger" disabled={busy} onClick={() => void rotate()}>
              Confirm rotate key
            </button>
            <button type="button" className="plain-btn" onClick={() => setPending(null)}>
              Keep current key
            </button>
          </div>
        </div>
      )}
      {error !== '' && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
