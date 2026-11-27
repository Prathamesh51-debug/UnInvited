import type { GatewayEvent } from '../events.js';
import type { WebhookEventType } from './types.js';

/**
 * Maps a gateway event to the webhook event types it matches. Pure, no I/O.
 *
 * Only `tool_quarantined` and `call_denied` participate. Every other kind
 * (including approval_requested, approval_allowed, approval_denied) maps to
 * the empty set: the design (A3) offers no approval webhook type.
 */
export function classifyEvent(e: GatewayEvent): Set<WebhookEventType> {
  const types = new Set<WebhookEventType>();
  if (e.kind === 'tool_quarantined') {
    types.add('tool_quarantined');
    if (e.reason === 'tool_changed') types.add('tool_changed');
    if (e.reason === 'identity_mismatch') types.add('identity_changed');
  } else if (e.kind === 'call_denied') {
    types.add('call_denied');
    if (e.reason === 'identity_mismatch') types.add('identity_changed');
  }
  return types;
}
