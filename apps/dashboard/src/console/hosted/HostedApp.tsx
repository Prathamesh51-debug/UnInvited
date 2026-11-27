import { useMemo, useState } from 'react';
import { ConsoleApp } from '../ConsoleApp';
import { createConsoleApi, type ConsoleApi } from '../consoleApi';
import { createHostedApi, HOSTED_ROUTES, KEY_STORAGE_KEY, type HostedApi, type KeyStorage } from './hostedApi';
import { KeyControls, KeyReveal } from './KeyForms';
import { Landing } from './Landing';

interface Reveal {
  secret: string;
  title: string;
}

/**
 * The hosted shell. Signed out it shows the landing page. Signed in it shows the reused console
 * with stdio controls hidden. The key is kept in localStorage and sent only as a bearer header.
 */
export function HostedApp({
  storage,
  api: hostedApi,
  makeConsoleApi,
}: {
  storage: KeyStorage;
  api?: HostedApi;
  /** Test seam. The default builds the HTTP client under `/api/ws`. */
  makeConsoleApi?: (key: string, onUnauthorized: () => void) => ConsoleApi;
}) {
  const api = useMemo(() => hostedApi ?? createHostedApi(), [hostedApi]);
  const [key, setKey] = useState<string | null>(() => storage.getItem(KEY_STORAGE_KEY));
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [note, setNote] = useState<string | undefined>(undefined);

  const signIn = (next: string) => {
    storage.setItem(KEY_STORAGE_KEY, next);
    setNote(undefined);
    setKey(next);
  };
  const signOut = (message?: string) => {
    storage.removeItem(KEY_STORAGE_KEY);
    setNote(message);
    setKey(null);
  };

  const consoleApi = useMemo(() => {
    if (key === null) return null;
    const drop = () => signOut('That key is no longer valid. Enter another key or create a new workspace.');
    return makeConsoleApi
      ? makeConsoleApi(key, drop)
      : createConsoleApi({ session: key, base: HOSTED_ROUTES.consoleBase, onUnauthorized: drop });
  }, [key, makeConsoleApi]);

  if (key === null || consoleApi === null) {
    return (
      <Landing
        api={api}
        {...(note !== undefined ? { note } : {})}
        onCreated={(created) => {
          signIn(created.key);
          setReveal({ secret: created.key, title: 'Your workspace key' });
        }}
        onAccepted={signIn}
      />
    );
  }

  return (
    <ConsoleApp
      api={consoleApi}
      hosted
      banner={reveal !== null && <KeyReveal secret={reveal.secret} title={reveal.title} onDone={() => setReveal(null)} />}
      actions={
        <KeyControls
          api={api}
          workspaceKey={key}
          onForget={() => signOut()}
          onRotated={(next) => {
            signIn(next);
            setReveal({ secret: next, title: 'Your new workspace key' });
          }}
        />
      }
    />
  );
}