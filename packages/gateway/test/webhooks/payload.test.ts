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

  it('has exact top-level and nested key sets per format', () => {
    const p = buildPayload({ id: 'w' }, event, 'tool_changed', 'd');
    const generic = serializeForFormat('generic', p) as Record<string, unknown>;
    expect(Object.keys(generic).sort()).toEqual(
      ['alias', 'deliveryId', 'kind', 'reason', 'tool', 'ts', 'webhookId'],
    );
    const slack = serializeForFormat('slack', p) as { blocks: Record<string, unknown>[] };
    expect(Object.keys(slack).sort()).toEqual(['blocks', 'text']);
    const discord = serializeForFormat('discord', p) as { embeds: Record<string, unknown>[] };
    expect(Object.keys(discord).sort()).toEqual(['allowed_mentions', 'content', 'embeds']);
    expect(Object.keys(discord.embeds[0]!).sort()).toEqual(['description', 'title']);
  });

  it('Slack blocks hold one mrkdwn section with the event lines', () => {
    const p = buildPayload({ id: 'w' }, event, 'tool_changed', 'd');
    const out = serializeForFormat('slack', p) as {
      text: string;
      blocks: { type: string; text: { type: string; text: string } }[];
    };
    expect(out.blocks).toHaveLength(1);
    expect(out.blocks[0]!.type).toBe('section');
    expect(out.blocks[0]!.text.type).toBe('mrkdwn');
    const lines = out.blocks[0]!.text.text.split('\n');
    expect(lines).toHaveLength(6);
    expect(lines[0]).toContain(out.text.replace('UnInvited: ', ''));
    expect(lines.slice(1).map((l) => l.split(':')[0])).toEqual(
      ['Event', 'Server', 'Tool', 'Reason', 'Time'],
    );
  });

  it('Discord embeds hold one embed with title and description', () => {
    const p = buildPayload({ id: 'w' }, event, 'tool_changed', 'd');
    const out = serializeForFormat('discord', p) as {
      content: string;
      embeds: { title: string; description: string }[];
    };
    expect(out.content).toContain('UnInvited');
    expect(out.embeds).toHaveLength(1);
    expect(out.embeds[0]!.title).toBe('UnInvited');
    expect(out.embeds[0]!.description.split('\n')).toHaveLength(5);
  });

  it('omits absent optional lines in Slack and Discord bodies', () => {
    const p = buildPayload({ id: 'w' }, { kind: 'call_denied', ts: 't' }, 'call_denied', 'd');
    const slack = serializeForFormat('slack', p) as { blocks: { text: { text: string } }[] };
    const discord = serializeForFormat('discord', p) as { embeds: { description: string }[] };
    const s = slack.blocks[0]!.text.text;
    const d = discord.embeds[0]!.description;
    for (const label of ['Server', 'Tool', 'Reason']) {
      expect(s).not.toContain(`${label}:`);
      expect(d).not.toContain(`${label}:`);
    }
    expect(d.split('\n')).toHaveLength(2);
  });

  it('is deterministic for the same input', () => {
    const p = buildPayload({ id: 'w' }, event, 'tool_changed', 'd');
    for (const f of ['generic', 'slack', 'discord'] as const) {
      expect(JSON.stringify(serializeForFormat(f, p))).toBe(JSON.stringify(serializeForFormat(f, p)));
    }
    expect(JSON.stringify(buildPayload({ id: 'w' }, event, 'tool_changed', 'd'))).toBe(JSON.stringify(p));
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
