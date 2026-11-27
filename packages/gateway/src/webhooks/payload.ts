import type { GatewayEvent } from '../events.js';
import type { WebhookDefinition, WebhookEventType, WebhookFormat, WebhookPayload } from './types.js';

const ZWSP = '\u200B';

/**
 * Builds the generic payload. Copies only the permitted GatewayEvent fields,
 * so nothing else (arguments, tokens, header values) can reach a delivery body.
 */
export function buildPayload(
  def: Pick<WebhookDefinition, 'id'>,
  event: GatewayEvent,
  type: WebhookEventType,
  deliveryId: string,
): WebhookPayload {
  const payload: WebhookPayload = { webhookId: def.id, deliveryId, kind: type, ts: event.ts };
  if (event.alias !== undefined) payload.alias = event.alias;
  if (event.tool !== undefined) payload.tool = event.tool;
  if (event.reason !== undefined) payload.reason = event.reason;
  return payload;
}

/** Replaces control characters (including newlines) so a value stays on one line. */
function flatten(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]/g, ' ');
}

/** Breaks autolinks and @-mentions with a zero-width space. */
function defuse(s: string): string {
  return s.replace(/:\/\//g, `:${ZWSP}//`).replace(/@/g, `@${ZWSP}`);
}

/** Slack mrkdwn: entity-escape &, <, > (kills <!channel>, <@U1>, <url|text>) and break formatting characters. */
export function escapeSlack(s: string): string {
  const escaped = flatten(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/([*_~`])/g, `$1${ZWSP}`);
  return defuse(escaped);
}

/** Discord markdown: backslash-escape markdown characters and break mentions and autolinks. */
export function escapeDiscord(s: string): string {
  const escaped = flatten(s).replace(/([\\*_~`|>#\-[\]():!<])/g, '\\$1');
  return defuse(escaped);
}

function describe(p: WebhookPayload, esc: (s: string) => string): string[] {
  const lines = [`Event: ${esc(p.kind)}`];
  if (p.alias !== undefined) lines.push(`Server: ${esc(p.alias)}`);
  if (p.tool !== undefined) lines.push(`Tool: ${esc(p.tool)}`);
  if (p.reason !== undefined) lines.push(`Reason: ${esc(p.reason)}`);
  lines.push(`Time: ${esc(p.ts)}`);
  return lines;
}

function genericBody(p: WebhookPayload): Record<string, string> {
  const out: Record<string, string> = {
    webhookId: p.webhookId,
    deliveryId: p.deliveryId,
    kind: p.kind,
    ts: p.ts,
  };
  if (p.alias !== undefined) out.alias = p.alias;
  if (p.tool !== undefined) out.tool = p.tool;
  if (p.reason !== undefined) out.reason = p.reason;
  return out;
}

/** Serializes a payload for a format, from WebhookPayload fields only. */
export function serializeForFormat(format: WebhookFormat, payload: WebhookPayload): unknown {
  if (format === 'slack') {
    const lines = describe(payload, escapeSlack);
    const text = `UnInvited: ${escapeSlack(payload.kind)}`;
    return {
      text,
      blocks: [
        { type: 'section', text: { type: 'mrkdwn', text: `*${text}*\n${lines.join('\n')}` } },
      ],
    };
  }
  if (format === 'discord') {
    const lines = describe(payload, escapeDiscord);
    return {
      content: `UnInvited: ${escapeDiscord(payload.kind)}`,
      embeds: [{ title: 'UnInvited', description: lines.join('\n') }],
      allowed_mentions: { parse: [] },
    };
  }
  return genericBody(payload);
}
