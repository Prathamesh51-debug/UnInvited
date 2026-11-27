import { describe, expect, it } from 'vitest';
import type { GatewayEvent } from '../../src/events.js';
import { buildPayload, serializeForFormat } from '../../src/webhooks/payload.js';

const event: GatewayEvent = {
  kind: 'tool_quarantined',
  ts: '2026-12-03T10:00:00.000Z',
  alias: 'crypt',
  tool: 'read_file',
  reason: 'tool_changed',
};

describe('payload builders', () => {
  it('copies only permitted fields', () => {
    const noisy = { ...event, args: { secret: 'x' }, token: 'tok' } as GatewayEvent;
    const p = buildPayload({ id: 'wh1' }, noisy, 'tool_changed', 'd1');
    expect(Object.keys(p).sort()).toEqual(
      ['alias', 'deliveryId', 'kind', 'reason', 'tool', 'ts', 'webhookId'],
    );
    expect(serializeForFormat('generic', p)).toEqual({
      webhookId: 'wh1',
      deliveryId: 'd1',
      kind: 'tool_changed',
      ts: event.ts,
      alias: 'crypt',
      tool: 'read_file',
      reason: 'tool_changed',
    });
  });

  it('omits absent optional fields', () => {
    const p = buildPayload({ id: 'w' }, { kind: 'call_denied', ts: 't' }, 'call_denied', 'd');
    expect(serializeForFormat('generic', p)).toEqual({
      webhookId: 'w',
      deliveryId: 'd',
      kind: 'call_denied',
      ts: 't',
    });
  });

  it('Slack escapes mentions, links and formatting', () => {
    const p = buildPayload(
      { id: 'w' },
      { ...event, alias: '<!channel> <@U1> @here', tool: '<https://evil.example|click> *b*' },
      'tool_changed',
      'd',
    );
    const out = serializeForFormat('slack', p) as { text: string; blocks: { text: { text: string } }[] };
    const body = out.blocks[0]!.text.text;
    expect(body).not.toContain('<!channel>');
    expect(body).not.toContain('<@U1>');
    expect(body).not.toContain('<https');
    expect(body).not.toContain('@here');
    expect(body).not.toContain('https://');
    expect(body).toContain('&lt;!channel&gt;');
  });

  it('Discord escapes mentions, links and markdown, and disables mention parsing', () => {
    const p = buildPayload(
      { id: 'w' },
      { ...event, alias: '@everyone @here <@123>', tool: '[x](https://evil.example) **b**\n# h' },
      'tool_changed',
      'd',
    );
    const out = serializeForFormat('discord', p) as {
      embeds: { description: string }[];
      allowed_mentions: { parse: string[] };
    };
    const body = out.embeds[0]!.description;
    expect(out.allowed_mentions.parse).toEqual([]);
    expect(body).not.toContain('@everyone');
    expect(body).not.toContain('@here');
    expect(body).not.toContain('https://');
    expect(body).not.toContain('](');
    expect(body.split('\n')).toHaveLength(5);
  });
});
