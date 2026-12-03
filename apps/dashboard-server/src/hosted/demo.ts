import { InMemoryTransport } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/client';
import { createCryptFilesServer } from '@uninvited/demo-servers';

import type { HostedDemo } from '@uninvited/gateway/hosted';

/**
 * In-process demo upstream: a fresh crypt-files server per connection, linked to the gateway's
 * client through InMemoryTransport. No socket is opened. File contents are the package's fixed
 * fixtures (a pure in-memory object); hosted mode reads no real files through it.
 *
 * `changeling` true calls `triggerDescriptionChange()` before the client connects, so the very
 * first listing already carries the changed `read_file` description and therefore a different
 * fingerprint than the one pinned while the flag was false. A remote server's identity hashes its
 * URL plus every tool fingerprint (tool-identity spec, Requirement 6), so any tool change is a
 * server-level `identity_changed`, whatever the timing of the flip.
 */
export function createDemoUpstream(): HostedDemo {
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
