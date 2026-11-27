import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { WebhookEventType, WebhookFormat, WebhookView } from '@uninvited/gateway/console-types';
import { CopyButton } from './ConnectView';
import { describeError, type ConsoleApi } from './consoleApi';

const EVENT_TYPES: { id: WebhookEventType; label: string }[] = [
  { id: 'tool_changed', label: 'Tool changed' },
  { id: 'tool_quarantined', label: 'Tool quarantined' },
  { id: 'call_denied', label: 'Call denied' },
  { id: 'identity_changed', label: 'Server identity changed' },
];

const EVENT_LABEL: Record<WebhookEventType, string> = {
  tool_changed: 'Tool changed',
  tool_quarantined: 'Tool quarantined',
  call_denied: 'Call denied',
  identity_changed: 'Server identity changed',
};

const FORMATS: { id: WebhookFormat; label: string }[] = [
  { id: 'generic', label: 'Generic JSON' },
  { id: 'slack', label: 'Slack' },
  { id: 'discord', label: 'Discord' },
];

const FORMAT_LABEL: Record<WebhookFormat, string> = { generic: 'Generic JSON', slack: 'Slack', discord: 'Discord' };

/**
 * Shows the signing secret once. The text lives only in the `secret` prop, which the parent holds
 * in React state and drops on close. Nothing here writes it to storage, a URL, or a cookie.
 */
function SecretDialog({ secret, onClose }: { secret: string; onClose: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="wh-secret-h"
      className="dialog"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <h3 id="wh-secret-h" tabIndex={-1} ref={heading}>
        Webhook created
      </h3>
      <p className="warning" role="note">
        This is the only time the signing secret is shown. Copy it now. Your receiver needs it to check each delivery.
      </p>
      <label htmlFor="wh-secret" className="pick">
        Signing secret
      </label>
      <textarea id="wh-secret" className="entry-text" readOnly rows={2} value={secret} spellCheck={false} />
      <div className="form-actions">
        <CopyButton text={secret} label="Copy secret" />
      </div>
      <div className="form-actions">
        <button type="button" className="plain-btn primary" onClick={onClose}>
          Close and forget the secret
        </button>
      </div>
    </div>
  );
}

function CreateForm({ api, onCreated }: { api: ConsoleApi; onCreated: (secret: string) => void }) {
  const [url, setUrl] = useState('');
  const [format, setFormat] = useState<WebhookFormat>('generic');
  const [types, setTypes] = useState<WebhookEventType[]>(['tool_changed']);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const toggle = (id: WebhookEventType, on: boolean) =>
    setTypes((cur) => (on ? [...cur.filter((t) => t !== id), id] : cur.filter((t) => t !== id)));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (types.length === 0) {
      setError('Choose at least one event type.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const created = await api.createWebhook({ url: url.trim(), format, subscribedTypes: types });
      setUrl('');
      onCreated(created.secret);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="console-form" onSubmit={submit} aria-labelledby="wh-new-form-h">
      <h3 id="wh-new-form-h">Create a webhook</h3>
      <label>
        Webhook URL
        <input value={url} onChange={(e) => setUrl(e.target.value)} type="url" autoComplete="off" required />
      </label>
      <label>
        Format
        <select value={format} onChange={(e) => setFormat(e.target.value as WebhookFormat)}>
          {FORMATS.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="header-row">
        <legend>Events to send</legend>
        {EVENT_TYPES.map((t) => (
          <label key={t.id} className="check">
            <input type="checkbox" checked={types.includes(t.id)} onChange={(e) => toggle(t.id, e.target.checked)} />
            {t.label}
          </label>
        ))}
      </fieldset>
      <div className="form-actions">
        <button type="submit" className="plain-btn primary" disabled={busy}>
          Create webhook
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

export function WebhooksView({ api }: { api: ConsoleApi }) {
  const [list, setList] = useState<WebhookView[] | null>(null);
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  // The one place the secret is held. Cleared on close and when this view unmounts.
  const [secret, setSecret] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setList(await api.listWebhooks());
      setError('');
    } catch (err) {
      setError(describeError(err));
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (id: string) => {
    setRemoving(null);
    try {
      await api.removeWebhook(id);
    } catch (err) {
      setError(describeError(err));
    }
    await load();
  };

  return (
    <>
      <section className="card servers" aria-labelledby="wh-h">
        <h2 id="wh-h">Webhooks</h2>
        {secret !== null && <SecretDialog secret={secret} onClose={() => setSecret(null)} />}
        {error !== '' && (
          <p className="notice" role="alert">
            {error}
          </p>
        )}
        {list === null ? (
          <p className="cap">Loading webhooks…</p>
        ) : list.length === 0 ? (
          <p className="cap">No webhooks yet. Create one below.</p>
        ) : (
          <ul className="item-list">
            {list.map((w) => (
              <li key={w.id} className="item">
                <h3>{w.url}</h3>
                <p>Format: {FORMAT_LABEL[w.format]}</p>
                <p>Events: {w.subscribedTypes.map((t) => EVENT_LABEL[t]).join(', ')}</p>
                {w.disabledAtMs !== undefined && (
                  <p className="status bad">Disabled after repeated failed deliveries.</p>
                )}
                {removing === w.id ? (
                  <div className="form-actions">
                    <button type="button" className="plain-btn danger" onClick={() => void remove(w.id)}>
                      Confirm remove {w.url}
                    </button>
                    <button type="button" className="plain-btn" onClick={() => setRemoving(null)}>
                      Keep {w.url}
                    </button>
                  </div>
                ) : (
                  <div className="form-actions">
                    <button type="button" className="plain-btn" onClick={() => setRemoving(w.id)}>
                      Remove {w.url}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="card servers" aria-labelledby="wh-new-h">
        <h2 id="wh-new-h">New webhook</h2>
        <CreateForm
          api={api}
          onCreated={(s) => {
            setSecret(s);
            void load();
          }}
        />
      </section>
    </>
  );
}
