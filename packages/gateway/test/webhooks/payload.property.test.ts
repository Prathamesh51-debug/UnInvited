import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { GatewayEvent } from '../../src/events.js';
import { buildPayload, serializeForFormat } from '../../src/webhooks/payload.js';
import { WEBHOOK_EVENT_TYPES, WEBHOOK_FORMATS } from '../../src/webhooks/types.js';
import type { WebhookFormat } from '../../src/webhooks/types.js';

const TIMEOUT = 60_000;

const KINDS = [
  'call_allowed',
  'call_denied',
  'tool_quarantined',
  'tool_list_changed',
  'upstream_connected',
  'upstream_failed',
  'invitation_used',
  'approval_requested',
  'approval_allowed',
  'approval_denied',
] as const;

/** Hostile fragments: mentions, links, markdown, control characters. */
const fragment = fc.constantFrom(
  '@everyone',
  '@here',
  '<!channel>',
  '<!here|here>',
  '<!everyone>',
  '<@U12345>',
  '<@U12345|name>',
  '<@123456789012345678>',
  '<@&123456789012345678>',
  '<#C123>',
  'http://evil.example/x',
  'https://evil.example/login',
  '<https://evil.example|click me>',
  '<http://evil.example>',
  '[click](https://evil.example)',
  '[x](javascript:alert(1))',
  '![img](https://evil.example/a.png)',
  '**bold**',
  '__u__',
  '~~s~~',
  '`code`',
  '```\nblock\n```',
  '> quote',
  '# heading',
  '|spoiler|',
  '\n',
  '\r\n',
  '\u2028',
  '\u0000',
  '\\',
  '&amp;',
  '&',
  '<',
  '>',
  '@',
  ':',
  '//',
  'plain',
  ' ',
);

const hostile = fc
  .array(fc.oneof(fragment, fc.string({ maxLength: 8 })), { minLength: 0, maxLength: 6 })
  .map((parts) => parts.join(''));

/** Unique canary values, never produced by the other generators. */
const canary = fc.stringMatching(/^[0-9a-f]{16}$/).map((h) => `CANARY_${h}`);

interface Sample {
  event: GatewayEvent;
  canaries: string[];
}

const sample: fc.Arbitrary<Sample> = fc
  .record({
    kind: fc.constantFrom(...KINDS),
    ts: fc.date({ min: new Date(0), max: new Date('2100-01-01'), noInvalidDate: true }).map((d) => d.toISOString()),
    alias: fc.option(hostile, { nil: undefined }),
    tool: fc.option(hostile, { nil: undefined }),
    reason: fc.option(hostile, { nil: undefined }),
    token: canary,
    arg: canary,
    header: canary,
    secret: canary,
    nested: canary,
  })
  .map((r) => {
    const event: Record<string, unknown> = { kind: r.kind, ts: r.ts };
    if (r.alias !== undefined) event.alias = r.alias;
    if (r.tool !== undefined) event.tool = r.tool;
    if (r.reason !== undefined) event.reason = r.reason;
    // Fields a GatewayEvent must never carry, injected at runtime to prove they are dropped.
    event.token = r.token;
    event.args = { path: r.arg, nested: { deep: r.nested } };
    event.headers = { Authorization: `Bearer ${r.header}` };
    event.secret = r.secret;
    event.detail = `leak ${r.arg}`;
    return {
      event: event as unknown as GatewayEvent,
      canaries: [r.token, r.arg, r.header, r.secret, r.nested],
    };
  });

const typeArb = fc.constantFrom(...WEBHOOK_EVENT_TYPES);
const formatArb = fc.constantFrom(...WEBHOOK_FORMATS);

function serialize(format: WebhookFormat, s: Sample, type: (typeof WEBHOOK_EVENT_TYPES)[number]) {
  const payload = buildPayload({ id: 'wh_test' }, s.event, type, 'del_test');
  return { payload, out: serializeForFormat(format, payload) };
}

/** Every string value anywhere in a JSON-like value. */
function strings(v: unknown, into: string[] = []): string[] {
  if (typeof v === 'string') into.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, into);
  else if (v !== null && typeof v === 'object') for (const x of Object.values(v)) strings(x, into);
  return into;
}

/** Removes backslash-escaped characters, which a Discord client renders literally. */
function unescapeDiscord(s: string): string {
  return s.replace(/\\[\s\S]/g, '');
}

const ALLOWED_KEYS = ['webhookId', 'deliveryId', 'kind', 'ts', 'alias', 'tool', 'reason'];

describe('webhook payloads carry no secret-shaped data', () => {
  // Feature: change-watch, Property 3: Webhook payloads never carry secret-shaped data
  it('Property 3: no format ever contains an injected canary, and the payload keys stay in the allowed set', () => {
    fc.assert(
      fc.property(sample, typeArb, formatArb, (s, type, format) => {
        const { payload, out } = serialize(format, s, type);
        for (const key of Object.keys(payload)) expect(ALLOWED_KEYS).toContain(key);
        const json = JSON.stringify(out);
        for (const c of s.canaries) expect(json).not.toContain(c);
        expect(JSON.stringify(payload)).not.toContain('CANARY_');
      }),
    );
  }, TIMEOUT);

  it('Property 3: generic output has only allowed keys with string values', () => {
    fc.assert(
      fc.property(sample, typeArb, (s, type) => {
        const { out } = serialize('generic', s, type);
        const record = out as Record<string, unknown>;
        for (const [key, value] of Object.entries(record)) {
          expect(ALLOWED_KEYS).toContain(key);
          expect(typeof value).toBe('string');
        }
      }),
    );
  }, TIMEOUT);

  it('Property 3: Slack text has no raw angle brackets, so no mention, channel ping, or link markup', () => {
    fc.assert(
      fc.property(sample, typeArb, (s, type) => {
        const { out } = serialize('slack', s, type);
        for (const text of strings(out)) {
          expect(text).not.toMatch(/[<>]/);
          expect(text).not.toMatch(/@(everyone|here|channel)/i);
          expect(text).not.toContain('://');
        }
      }),
    );
  }, TIMEOUT);

  it('Property 3: Discord text has no active mention or link, and allowed_mentions.parse is empty', () => {
    fc.assert(
      fc.property(sample, typeArb, (s, type) => {
        const { out } = serialize('discord', s, type);
        const body = out as { allowed_mentions?: { parse?: unknown[] } };
        expect(body.allowed_mentions?.parse).toEqual([]);
        for (const text of strings(out)) {
          const active = unescapeDiscord(text);
          expect(active).not.toMatch(/@(everyone|here)/i);
          expect(active).not.toMatch(/<[@!#&]/);
          expect(active).not.toMatch(/<https?:/i);
          expect(active).not.toContain('://');
          expect(active).not.toMatch(/\]\(/);
        }
      }),
    );
  }, TIMEOUT);
});
