import type { ReasonCode } from '../decision.js';

/** Event types a webhook can subscribe to, derived from existing GatewayEvent kinds and reasons. */
export const WEBHOOK_EVENT_TYPES = [
  'tool_changed',
  'tool_quarantined',
  'call_denied',
  'identity_changed',
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

export const WEBHOOK_FORMATS = ['generic', 'slack', 'discord'] as const;
export type WebhookFormat = (typeof WEBHOOK_FORMATS)[number];

export interface WebhookDefinition {
  /** Opaque random id; used in logs and delivery metadata, never the secret. */
  id: string;
  url: string;
  format: WebhookFormat;
  subscribedTypes: readonly WebhookEventType[];
  /** Sealed (hosted) or permission-protected local secret text. Never returned by list calls. */
  secretSealed: string;
  createdAtMs: number;
  /** Set after retries were exhausted repeatedly. */
  disabledAtMs?: number;
}

/** The only fields ever serialized into a delivery body. */
export interface WebhookPayload {
  webhookId: string;
  /** Unique per delivery, stable across retries of the same delivery. */
  deliveryId: string;
  kind: WebhookEventType;
  /** ISO 8601, copied from GatewayEvent.ts. */
  ts: string;
  alias?: string;
  tool?: string;
  reason?: ReasonCode;
}

/** A definition without the stored secret, safe to list. */
export type WebhookView = Omit<WebhookDefinition, 'secretSealed'>;

/** Creation response: the view plus the plaintext secret, shown exactly once. */
export interface CreatedWebhook {
  webhook: WebhookView;
  secret: string;
}
