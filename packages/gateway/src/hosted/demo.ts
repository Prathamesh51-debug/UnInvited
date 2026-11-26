import type { Transport } from '@modelcontextprotocol/client';

/**
 * In-process demo upstream port. The implementation lives in `apps/dashboard-server` because
 * `@uninvited/demo-servers` depends on this package, so the gateway cannot import it.
 */
export interface DemoUpstream {
  /**
   * Starts a fresh demo server and returns the client end of an in-process transport.
   * `changeling` true means the server already lists the changed `read_file` description.
   * No socket is opened.
   */
  connect(changeling: boolean): Promise<Transport>;
}

/** The only URL the hosted connector routes to the demo upstream. Compared exactly, never parsed. */
export const DEMO_UPSTREAM_URL = 'uninvited-demo://crypt-files';
