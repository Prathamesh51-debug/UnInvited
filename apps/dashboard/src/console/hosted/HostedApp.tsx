import { useEffect, useMemo, useState } from 'react';
import { ConsoleApp } from '../ConsoleApp';
import { createConsoleApi, type ConsoleApi } from '../consoleApi';
import { createLiveApi, type LiveApi } from '../liveApi';
import { createApprovalsApi, type ApprovalsApi } from '../approvalsApi';
import {
  createDemoApi,
  createHostedApi,
  HOSTED_ROUTES,
  KEY_STORAGE_KEY,
  type DemoApi,
  type HostedApi,
  type KeyStorage,
} from './hostedApi';
import { EphemeralBanner } from './EphemeralBanner';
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
  makeLive,
  makeDemo,
  makeApprovals,
}: {
  storage: KeyStorage;
  api?: HostedApi;
  /** Test seam. The default builds the HTTP client under `/api/ws`. */
  makeConsoleApi?: (key: string, onUnauthorized: () => void) => ConsoleApi;
  /** Test seam. The default reads the live relay at /api/ws/live. Without makeConsoleApi only. */
  makeLive?: (key: string, onUnauthorized: () => void) => LiveApi;
  /** Test seam for the demo-server calls. */
  makeDemo?: (key: string, onUnauthorized: () => void) => DemoApi;
  /** Test seam. The default reads and writes under /api/ws. Without makeConsoleApi only. */
  makeApprovals?: (key: string, onUnauthorized: () => void) => ApprovalsApi;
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
    const drop = () => signOut('This workspace is no longer available. Enter another key or create a new workspace.');
    return makeConsoleApi
      ? makeConsoleApi(key, drop)
      : createConsoleApi({ session: key, base: HOSTED_ROUTES.consoleBase, onUnauthorized: drop });
  }, [key, makeConsoleApi]);

  const drop = () => signOut('This workspace is no longer available. Enter another key or create a new workspace.');
  const live = useMemo(() => {
    if (key === null) return undefined;
    if (makeLive) return makeLive(key, drop);
    return makeConsoleApi ? undefined : createLiveApi({ session: key, base: HOSTED_ROUTES.consoleBase, onUnauthorized: drop });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, makeConsoleApi, makeLive]);
  const demo = useMemo(() => {
    if (key === null) return undefined;
    return makeDemo ? makeDemo(key, drop) : createDemoApi({ key, onUnauthorized: drop });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, makeDemo]);

  const approvals = useMemo(() => {
    if (key === null) return undefined;
    if (makeApprovals) return makeApprovals(key, drop);
    return makeConsoleApi ? undefined : createApprovalsApi({ session: key, base: HOSTED_ROUTES.consoleBase, onUnauthorized: drop });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, makeConsoleApi, makeApprovals]);

  // Ephemeral storage: the workspace's own report wins; the public status is the fallback.
  const [statusEphemeral, setStatusEphemeral] = useState(false);
  const [trackerEnabled, setTrackerEnabled] = useState(false);
  const [infoEphemeral, setInfoEphemeral] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    api.status().then(
      (s) => {
        if (!alive) return;
        setStatusEphemeral(s.ephemeral);
        setTrackerEnabled(s.tracker);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [api]);
  useEffect(() => {
    setInfoEphemeral(undefined);
    if (consoleApi === null) return undefined;
    let alive = true;
    consoleApi.info().then(
      (i) => alive && setInfoEphemeral(i.hosted?.ephemeral),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [consoleApi]);
  const ephemeral = infoEphemeral ?? statusEphemeral;

  if (key === null || consoleApi === null) {
    return (
      <Landing
        api={api}
        tracker={trackerEnabled}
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
      live={live}
      demo={demo}
      approvals={approvals}
      hosted
      banner={
        <>
          <EphemeralBanner ephemeral={ephemeral} />
          {reveal !== null && <KeyReveal secret={reveal.secret} title={reveal.title} onDone={() => setReveal(null)} />}
        </>
      }
      actions={
        <>
          {trackerEnabled && (
            <a className="plain-btn" href={HOSTED_ROUTES.tracker}>
              Tracker
            </a>
          )}
          <details className="workspace-settings">
            <summary>Workspace settings</summary>
              <KeyControls
            api={api}
            workspaceKey={key}
            onForget={() => signOut()}
            onRotated={(next) => {
              signIn(next);
              setReveal({ secret: next, title: 'Your new workspace key' });
            }}
            />
          </details>
        </>
      }
    />
  );
}