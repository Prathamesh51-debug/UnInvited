// The console route table for hosted mode: the same routes the local console serves, minus the
// session exchange (hosted routes are authenticated by the workspace key instead).
import type { RouteDef } from '../console/http.js';
import { createRoutes } from '../console/routes.js';
import type { SessionStore } from '../console/session.js';

/** A session store that never accepts anything; `POST /api/session` is removed below anyway. */
const NO_SESSIONS: SessionStore = {
  secret: '',
  exchange: () => ({ status: 'rejected' }),
  verify: () => false,
  size: () => 0,
};

export interface HostedConsoleRoutesOptions {
  heartbeatMs?: number;
  /** Global cap of open `/api/live` streams. */
  maxLiveStreams?: number;
}

export function createHostedConsoleRoutes(opts: HostedConsoleRoutesOptions = {}): RouteDef[] {
  return createRoutes({
    sessions: NO_SESSIONS,
    ...(opts.heartbeatMs === undefined ? {} : { heartbeatMs: opts.heartbeatMs }),
    ...(opts.maxLiveStreams === undefined ? {} : { maxLiveStreams: opts.maxLiveStreams }),
  }).filter((r) => r.pattern !== '/api/session');
}
