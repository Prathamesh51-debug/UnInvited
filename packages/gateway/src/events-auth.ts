// Who may read /events: the holder of an invitation that this gateway's root key signed, that is not
// revoked, and that the authority allows for the reserved tool `uninvited__events` on the resource
// `/events/`, bound to this gateway's session. A token for ordinary tools does not cover it, so a
// console is handed a dedicated, narrow invitation. Fails closed; the token text never leaves here.
import type { Authority } from '@uninvited/authority';
import type { RevocationStore } from './revocation-store.js';
import { MAX_TOKEN_BYTES } from './authority-check.js';

export const EVENTS_TOOL = 'uninvited__events';
export const EVENTS_RESOURCE = '/events/';

export interface EventsAuthDeps {
  authority: Authority;
  rootPublicKey: Parameters<Authority['parse']>[1];
  session: string;
  now: () => Date;
  revocationStore?: RevocationStore;
}

export function createEventsAuthorizer(d: EventsAuthDeps): (token: string) => Promise<boolean> {
  return async (text) => {
    try {
      if (text === '' || Buffer.byteLength(text, 'utf8') > MAX_TOKEN_BYTES) return false;
      const token = d.authority.parse(text, d.rootPublicKey);
      if (d.revocationStore !== undefined) {
        const answers = await Promise.all(token.revocationIds.map((id) => d.revocationStore!.isRevoked(id)));
        if (answers.some((r) => r)) return false;
      }
      const r = d.authority.authorize(token, {
        server: 'uninvited',
        tool: 'events',
        resource: EVENTS_RESOURCE,
        session: d.session,
        now: d.now(),
      });
      return r.verdict === 'ALLOW';
    } catch {
      return false;
    }
  };
}
