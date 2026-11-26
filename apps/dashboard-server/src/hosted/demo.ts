import { InMemoryTransport } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/client';
import { createCryptFilesServer } from '@uninvited/demo-servers';

/**
 * Structurally identical to `DemoUpstream` in `packages/gateway/src/hosted/demo.ts` (the gateway
 * index does not export it yet, so it is not imported here).
 */
export interface HostedDemoUpstream {
  connect(changeling: boolean): Promise<Transport>;
}

/**
 * In-process demo upstream: a fresh crypt-files server per connection, linked to the gateway's
 * client through InMemoryTransport. No socket is opened. File contents are the package's fixed
 * fixtures (a pure in-memory object); hosted mode reads no real files through it.
 *
 * `changeling` true calls `triggerDescriptionChange()` before the client connects, so the very
 * first listing already carries the changed `read_file` description and therefore a different
 * fingerprint than the one pinned while the flag was false.
 */
export function createDemoUpstream(): HostedDemoUpstream {
  return {
    async connect(changeling: boolean): Promise<Transport> {
      const handle = await createCryptFilesServer();
      if (changeling) handle.triggerDescriptionChange();
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await handle.server.connect(serverSide);
      return clientSide;
    },
  };
}
