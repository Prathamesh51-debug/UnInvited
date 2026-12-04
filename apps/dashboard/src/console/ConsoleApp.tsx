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
import { HOSTED_ROUTES, type DemoApi } from './hosted/hostedApi';
import { FirstRunChecklist } from './FirstRunChecklist';

const PRIMARY_VIEWS = [
  { id: 'servers', label: 'Servers' },
  { id: 'tools', label: 'Tools' },
  { id: 'invitations', label: 'Invitations' },
  { id: 'connect', label: 'Connect' },
  { id: 'gateway', label: 'Gateway' },
] as const;

/** Advanced views, kept under the More disclosure. */
const MORE_VIEWS = [
  { id: 'approvals', label: 'Approvals' },
  { id: 'webhooks', label: 'Webhooks' },
  { id: 'usage', label: 'Usage' },
  { id: 'live', label: 'Live' },
] as const;

type ViewId = (typeof PRIMARY_VIEWS)[number]['id'] | (typeof MORE_VIEWS)[number]['id'];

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
  const setup = hosted ? new URLSearchParams(window.location.search).get('setup') : null;
  const [view, setView] = useState<ViewId>(() => {
    if (setup === 'demo' || setup === 'gateway') return 'gateway';
    if (setup === 'tools') return 'tools';
    if (setup === 'permissions') return 'invitations';
    return 'servers';
  });
  const [alias, setAlias] = useState<string | undefined>(undefined);
  const [approvalSignal, setApprovalSignal] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);
  const [copySignal, setCopySignal] = useState(0);
  const onCopied = () => setCopySignal((n) => n + 1);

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

  const setupViews = PRIMARY_VIEWS.filter((v) => v.id === 'tools' || v.id === 'invitations');
  const advancedViews = MORE_VIEWS.filter(
    (v) => (v.id !== 'live' || live !== undefined) && (v.id !== 'approvals' || approvals !== undefined),
  );
  const moreViews = hosted ? [...setupViews, ...advancedViews] : advancedViews;
  const moreActive = moreViews.some((v) => v.id === view);
  const showMore = moreOpen || moreActive;
  const tab = (v: { id: ViewId; label: string }) => (
    <button
      key={v.id}
      type="button"
      className={v.id === view ? 'view-tab on' : 'view-tab'}
      aria-current={v.id === view ? 'page' : undefined}
      onClick={() => setView(v.id)}
    >
      {v.label}
    </button>
  );

  return (
    <div className={hosted ? 'app page console hosted-workspace' : 'app page console'}>
      <header className="top">
        <div className="title">
          <h1>UnInvited</h1>
          <p className="sub tagline">{hosted ? 'Add your MCP server, then choose which tools your agent can use.' : 'Console · Review the servers and tools you invited.'}</p>
        </div>
        {actions}
      </header>
      <nav aria-label="Console views" className="views">
        {hosted && <a className="view-tab" href={HOSTED_ROUTES.watch}>Back to home</a>}
        {PRIMARY_VIEWS.filter((v) => hosted ? v.id === 'servers' || v.id === 'gateway' : v.id !== 'gateway').map(tab)}
        {hosted ? (
          <select
            className="view-tab workspace-view-select"
            aria-label="More workspace views"
            value={moreActive ? view : ''}
            onChange={(event) => {
              const selected = moreViews.find((item) => item.id === event.target.value);
              if (selected) setView(selected.id);
            }}
          >
            <option value="" disabled>More</option>
            {setupViews.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            {advancedViews.length > 0 && (
              <optgroup label="Advanced">
                {advancedViews.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </optgroup>
            )}
          </select>
        ) : (
          <>
            <button type="button" className={showMore ? 'view-tab more on' : 'view-tab more'}
              aria-expanded={showMore} aria-controls="more-views" onClick={() => setMoreOpen(!showMore)}>
              More
            </button>
            <div id="more-views" className="more-views" hidden={!showMore}>
              {advancedViews.map(tab)}
            </div>
          </>
        )}
        {hosted && <a className="view-tab" href="/setup-guide.html">Setup Guide</a>}
      </nav>
      <main className="console-main">
        {banner}
        {!hosted && <FirstRunChecklist api={api} hosted={false} refreshKey={view} copySignal={copySignal} />}
        {view === 'servers' && (
          <ServersView
            api={api}
            hosted={hosted}
            setup={setup}
            onOpenTools={(a) => {
              setAlias(a);
              setView('tools');
            }}
          />
        )}
        {view === 'tools' && <ToolsView api={api} initialAlias={alias} />}
        {view === 'invitations' && <InvitationsView api={api} hosted={hosted} />}
        {view === 'webhooks' && <WebhooksView api={api} />}
        {view === 'connect' && <ConnectView api={api} onCopied={onCopied} />}
        {view === 'gateway' && hosted && <GatewayPanel api={api} demo={demo} onCopied={onCopied} showDemoFirst={setup === 'demo'} />}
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
