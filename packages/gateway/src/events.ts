import type { ReasonCode } from './decision.js';

export type GatewayEventKind =
  | 'call_allowed'
  | 'call_denied'
  | 'tool_quarantined'
  | 'tool_list_changed'
  | 'upstream_connected'
  | 'upstream_failed'
  | 'invitation_used'
  | 'approval_requested'
  | 'approval_allowed'
  | 'approval_denied';

/** Minimal, secret-free event: no arguments, no token text, no free-text detail. */
export interface GatewayEvent {
  kind: GatewayEventKind;
  ts: string;
  alias?: string;
  tool?: string;
  reason?: ReasonCode;
}

export interface GatewayEvents {
  emit(e: GatewayEvent): void;
  /** Returns an unsubscribe function. */
  subscribe(fn: (e: GatewayEvent) => void): () => void;
  /** Buffered history, oldest first, for late subscribers. */
  history(): readonly GatewayEvent[];
}

export const DEFAULT_EVENT_BUFFER = 500;

/** In-process event bus with a bounded ring buffer (oldest entries evicted first). */
export function createGatewayEvents(bufferSize: number = DEFAULT_EVENT_BUFFER): GatewayEvents {
  const size = Number.isInteger(bufferSize) && bufferSize > 0 ? bufferSize : DEFAULT_EVENT_BUFFER;
  const buffer: GatewayEvent[] = [];
  const subscribers = new Set<(e: GatewayEvent) => void>();
  return {
    emit(e) {
      buffer.push(e);
      if (buffer.length > size) buffer.splice(0, buffer.length - size);
      for (const fn of [...subscribers]) {
        try {
          fn(e);
        } catch {
          // a failing subscriber never blocks the others
        }
      }
    },
    subscribe(fn) {
      subscribers.add(fn);
      return () => {
        subscribers.delete(fn);
      };
    },
    history() {
      return [...buffer];
    },
  };
}
