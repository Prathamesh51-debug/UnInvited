import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { createConsoleApi, SESSION_KEY, type ConsoleApi } from './consoleApi';
import { ServersView } from './ServersView';
import { ToolsView } from './ToolsView';
import { InvitationsView } from './InvitationsView';
import { WebhooksView } from './WebhooksView';
import { ConnectView } from './ConnectView';
import { UsageView } from './UsageView';
import { LiveView } from './LiveView';
import { createLiveApi, type LiveApi } from './liveApi';
import { ApprovalsView } from './ApprovalsView';
import { ApprovalRulesView } from './ApprovalRulesView';
import { createApprovalsApi, type ApprovalsApi } from './approvalsApi';
import { GatewayPanel } from './hosted/GatewayPanel';
import type { DemoApi } from './hosted/hostedApi';

const VIEWS = [
  { id: 'servers', label: 'Servers' },
  { id: 'tools', label: 'Tools' },
  { id: 'invitations', label: 'Invitations' },
  { id: 'webhooks', label: 'Webhooks' },
  { id: 'connect', label: 'Connect' },
  { id: 'gateway', label: 'Gateway' },
  { id: 'approvals', label: 'Approvals' },
  { id: 'live', label: 'Live' },
  { id: 'usage', label: 'Usage' },
] as const;

type ViewId = (typeof VIEWS)[number]['id'];

/** The console shell: masthead, view switcher, and the active view. */
export function ConsoleApp({
  api,
  live,
  hosted = false,
  actions,
  banner,
  demo,
  approvals,
}: {
  api: ConsoleApi;
  live?: LiveApi | undefined;
  /** Hosted workspace: stdio controls are hidden. */
  hosted?: boolean;
  /** Extra header controls (the hosted shell puts its key controls here). */
  actions?: ReactNode;
  /** Shown at the top of the main area (the hosted shell shows the one-time key here). */
  banner?: ReactNode;
  /** Hosted demo-server calls. Without it the Gateway view shows no demo controls. */
  demo?: DemoApi | undefined;
  /** Human approvals. Without it the Approvals tab is hidden. */
  approvals?: ApprovalsApi | undefined;
}) {
  const [view, setView] = useState<ViewId>('servers');
  const [alias, setAlias] = useState<string | undefined>(undefined);
  const [approvalSignal, setApprovalSignal] = useState(0);

  // Refetch pending approvals as soon as the gateway reports an approval_ event. The view's own timer is the fallback.
  useEffect(() => {
    if (live === undefined || approvals === undefined) return undefined;
    const ctl = new AbortController();
    live
      .stream(
        (e) => {
          if (e.kind.startsWith('approval_')) setApprovalSignal((n) => n + 1);
        },
        () => undefined,
        ctl.signal,
      )
      .catch(() => undefined);
    return () => ctl.abort();
  }, [live, approvals]);

  return (
    <div className="app page console">
      <header className="top">
        <div className="title">
          <h1>UnInvited</h1>
          <p className="sub tagline">Console · Review the servers and tools you invited.</p>
        </div>
        {actions}
      </header>
      <nav aria-label="Console views" className="views">
        {VIEWS.filter((v) => (v.id !== 'live' || live !== undefined) && (v.id !== 'gateway' || hosted) && (v.id !== 'approvals' || approvals !== undefined)).map((v) => (
          <button
            key={v.id}
            type="button"
            className={v.id === view ? 'view-tab on' : 'view-tab'}
            aria-current={v.id === view ? 'page' : undefined}
            onClick={() => setView(v.id)}
          >
            {v.label}
          </button>
        ))}
      </nav>
      <main className="console-main">
        {banner}
        {view === 'servers' && (
          <ServersView
            api={api}
            hosted={hosted}
            onOpenTools={(a) => {
              setAlias(a);
              setView('tools');
            }}
          />
        )}
        {view === 'tools' && <ToolsView api={api} initialAlias={alias} />}
        {view === 'invitations' && <InvitationsView api={api} />}
        {view === 'webhooks' && <WebhooksView api={api} />}
        {view === 'connect' && <ConnectView api={api} />}
        {view === 'gateway' && hosted && <GatewayPanel api={api} demo={demo} />}
        {view === 'approvals' && approvals !== undefined && (
          <>
            <ApprovalsView api={approvals} refreshSignal={approvalSignal} />
            <ApprovalRulesView api={approvals} />
          </>
        )}
        {view === 'live' && live !== undefined && <LiveView live={live} hosted={hosted} />}
        {view === 'usage' && <UsageView api={api} />}
      </main>
    </div>
  );
}

/** Holds the session. A 401 from the API drops it and shows the sign-in note. */
export function ConsoleRoot({
  initialSession,
  makeApi,
  makeLive,
  makeApprovals,
}: {
  initialSession: string | null;
  makeApi?: (session: string, onUnauthorized: () => void) => ConsoleApi;
  makeLive?: (session: string, onUnauthorized: () => void) => LiveApi;
  makeApprovals?: (session: string, onUnauthorized: () => void) => ApprovalsApi;
}) {
  const [session, setSession] = useState<string | null>(initialSession);
  const api = useMemo(() => {
    if (session === null) return null;
    const drop = () => {
      window.sessionStorage.removeItem(SESSION_KEY);
      setSession(null);
    };
    return makeApi ? makeApi(session, drop) : createConsoleApi({ session, onUnauthorized: drop });
  }, [session, makeApi]);

  const live = useMemo(() => {
    if (session === null) return undefined;
    const drop = () => {
      window.sessionStorage.removeItem(SESSION_KEY);
      setSession(null);
    };
    if (makeLive) return makeLive(session, drop);
    return makeApi ? undefined : createLiveApi({ session, onUnauthorized: drop });
  }, [session, makeApi, makeLive]);

  const approvals = useMemo(() => {
    if (session === null) return undefined;
    const drop = () => {
      window.sessionStorage.removeItem(SESSION_KEY);
      setSession(null);
    };
    if (makeApprovals) return makeApprovals(session, drop);
    return makeApi ? undefined : createApprovalsApi({ session, onUnauthorized: drop });
  }, [session, makeApi, makeApprovals]);

  if (api === null) {
    return (
      <div className="app page console">
        <main className="console-main">
          <section className="card servers">
            <h1 className="plain">UnInvited console</h1>
            <p role="status">
              No session. Start <code>uninvited ui</code> and open the one-time URL it prints.
            </p>
          </section>
        </main>
      </div>
    );
  }
  return <ConsoleApp api={api} live={live} approvals={approvals} />;
}
