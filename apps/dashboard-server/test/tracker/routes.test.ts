import type { TrackerHistoryRow } from '@uninvited/gateway/hosted';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MAX_PAGE_ROWS_PER_SERVER,
  MAX_PAGE_SERVERS,
  MAX_RSS_ITEMS,
  escapeMarkup,
  renderTrackerPage,
  renderTrackerRss,
} from '../../src/tracker/routes.js';

const row = (o: Partial<TrackerHistoryRow> & { seq: number }): TrackerHistoryRow => ({
  serverAlias: 'a',
  atMs: 1_700_000_000_000 + o.seq * 1000,
  kind: 'change',
  toolsAdded: [],
  toolsRemoved: [],
  toolsChanged: [],
  ...o,
});

describe('tracker page', () => {
  it('states that the list ships empty when there are no servers', () => {
    const html = renderTrackerPage([], new Map());
    expect(html).toContain('ships empty');
    expect(html).toContain('does not verify');
    expect(html).not.toMatch(/<style|<script|style=/);
  });

  it('renders added, removed and changed tools with field diffs, newest first, escaped', () => {
    const rows = [
      row({ seq: 1, toolsAdded: ['old'] }),
      row({
        seq: 2,
        toolsAdded: ['<b>new</b>'],
        toolsRemoved: ['gone'],
        toolsChanged: [{ name: 'read', diff: [{ field: 'description', before: 'a', after: '<script>x</script>' }] }],
      }),
    ];
    const html = renderTrackerPage([{ alias: 'a&b' }], { 'a&b': rows });
    expect(html).toContain('<h2>a&amp;b</h2>');
    expect(html).toContain('+ added: &lt;b&gt;new&lt;/b&gt;');
    expect(html).toContain('- removed: gone');
    expect(html).toContain('~ changed: read');
    expect(html).toContain('~ description: &quot;a&quot; -&gt; &quot;&lt;script&gt;x&lt;/script&gt;&quot;');
    expect(html).not.toContain('<script>');
    expect(html.indexOf('new')).toBeLessThan(html.indexOf('old'));
  });

  it('renders an unreachable row with its reason code', () => {
    const html = renderTrackerPage([{ alias: 'a' }], new Map([['a', [row({ seq: 1, kind: 'unreachable', detail: 'host_denied' })]]]));
    expect(html).toContain('Unreachable');
    expect(html).toContain('host_denied');
  });

  it('bounds rows per server', () => {
    const rows = Array.from({ length: MAX_PAGE_ROWS_PER_SERVER + 50 }, (_, i) => row({ seq: i }));
    const html = renderTrackerPage([{ alias: 'a' }], new Map([['a', rows]]));
    expect(html.split('<li ').length - 1).toBe(MAX_PAGE_ROWS_PER_SERVER);
  });
});

describe('tracker rss', () => {
  it('is a valid empty channel when there are no rows', () => {
    const xml = renderTrackerRss([]);
    expect(xml.startsWith('<?xml version="1.0"')).toBe(true);
    expect(xml).toContain('<rss version="2.0">');
    expect(xml).toContain('ships empty');
    expect(xml).not.toContain('<item>');
  });

  it('escapes special characters, orders newest first and caps items', () => {
    const rows = [
      row({ seq: 1, serverAlias: 'x', toolsAdded: ['t1'] }),
      row({ seq: 2, serverAlias: 'y', toolsAdded: ['a<b>&"\'\u0001'] }),
    ];
    const xml = renderTrackerRss(rows, { baseUrl: 'https://example.org/' });
    expect(xml).toContain('<link>https://example.org/tracker</link>');
    expect(xml).toContain('a&lt;b&gt;&amp;&quot;&#39;');
    expect(xml).not.toContain('\u0001');
    expect(xml.indexOf('y: tool changes')).toBeLessThan(xml.indexOf('x: tool changes'));
    const many = Array.from({ length: MAX_RSS_ITEMS + 10 }, (_, i) => row({ seq: i }));
    expect(renderTrackerRss(many).split('<item>').length - 1).toBe(MAX_RSS_ITEMS);
  });
});

const HOSTILE = `<script>alert(1)</script>&amp;"'<![CDATA[x]]></item></channel><img onerror=x>\u0000\u0001\u001f\u000b`;
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/;

/** Minimal XML 1.0 well-formedness check: balanced tags, only known entities, no raw `<`/`>` in text. Returns tag names in order. */
function parseXml(xml: string): string[] {
  const body = xml.replace(/^<\?xml[^?]*\?>\s*/, '');
  const stack: string[] = [];
  const order: string[] = [];
  const re = /<(\/?)([A-Za-z][\w:-]*)((?:\s+[\w:-]+="[^"<&]*")*)\s*(\/?)>|([^<>]*)/gy;
  let pos = 0;
  while (pos < body.length) {
    re.lastIndex = pos;
    const m = re.exec(body);
    if (!m || m[0] === '') throw new Error(`not well-formed at ${pos}`);
    pos = re.lastIndex;
    if (m[5] !== undefined) {
      if (/&(?!amp;|lt;|gt;|quot;|#39;)/.test(m[5])) throw new Error('bad entity');
      continue;
    }
    const name = m[2]!;
    if (m[1] === '/') {
      if (stack.pop() !== name) throw new Error(`mismatched </${name}>`);
    } else {
      order.push(name);
      if (m[4] !== '/') stack.push(name);
    }
  }
  if (stack.length !== 0) throw new Error('unclosed tags');
  return order;
}

const hostileRow = (seq: number, alias = HOSTILE): TrackerHistoryRow =>
  row({
    seq,
    serverAlias: alias,
    toolsAdded: [HOSTILE],
    toolsRemoved: [HOSTILE],
    toolsChanged: [{ name: HOSTILE, diff: [{ field: 'description', before: HOSTILE, after: { k: HOSTILE } }] }],
  });

describe('hostile strings', () => {
  it('are escaped in the page, which keeps only known tags and no inline style or script', () => {
    const rows = [hostileRow(1), row({ seq: 2, kind: 'unreachable', detail: HOSTILE })];
    const html = renderTrackerPage([{ alias: HOSTILE }], new Map([[HOSTILE, rows]]));
    expect(html).not.toMatch(FORBIDDEN_CONTROL);
    expect(html).not.toContain('<![CDATA[');
    expect(html).not.toContain(']]>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    const tags = html.match(/<[^>]*>/g) ?? [];
    const allowed = new Set(['!doctype', 'html', 'head', 'meta', 'title', 'link', 'body', 'main', 'h1', 'h2', 'p', 'a', 'section', 'ul', 'li', 'time', 'pre']);
    for (const t of tags) {
      const name = /^<\/?([A-Za-z!][\w!-]*)/.exec(t)?.[1]?.toLowerCase();
      expect(allowed.has(name ?? '')).toBe(true);
      expect(t).not.toMatch(/\sstyle\s*=|\son\w+\s*=/i);
    }
    expect(html).not.toMatch(/<style|<script/i);
  });

  it('are escaped in the feed, which stays well-formed XML', () => {
    const rows = [hostileRow(1, HOSTILE), row({ seq: 2, serverAlias: HOSTILE, kind: 'unreachable', detail: HOSTILE })];
    const xml = renderTrackerRss(rows, { baseUrl: 'https://example.org' });
    expect(xml).not.toMatch(FORBIDDEN_CONTROL);
    expect(xml).not.toContain('<![CDATA[');
    expect(xml).not.toContain(']]>');
    expect(xml).toContain(']]&gt;');
    const tags = parseXml(xml);
    expect(tags.filter((t) => t === 'item')).toHaveLength(2);
    expect(tags.filter((t) => t === 'script' || t === 'img')).toHaveLength(0);
  });
});

describe('feed structure and bounds', () => {
  it('parses as XML with the expected item count and newest-first order', () => {
    const rows = [1, 3, 2, 5, 4].map((seq) => row({ seq, serverAlias: `s${seq}`, toolsAdded: ['t'] }));
    const xml = renderTrackerRss(rows);
    expect(parseXml(xml).filter((t) => t === 'item')).toHaveLength(5);
    const titles = [...xml.matchAll(/<item><title>(s\d): tool changes/g)].map((m) => m[1]);
    expect(titles).toEqual(['s5', 's4', 's3', 's2', 's1']);
  });

  it('keeps a full-size feed well-formed', () => {
    const rows = Array.from({ length: MAX_RSS_ITEMS + 5 }, (_, i) => hostileRow(i, `s${i}`));
    expect(parseXml(renderTrackerRss(rows)).filter((t) => t === 'item')).toHaveLength(MAX_RSS_ITEMS);
  });

  it('shows at most 20 servers on the page', () => {
    const servers = Array.from({ length: 25 }, (_, i) => ({ alias: `srv${i}` }));
    const html = renderTrackerPage(servers, new Map());
    expect(html.split('<section>').length - 1).toBe(MAX_PAGE_SERVERS);
    expect(html).toContain('srv19');
    expect(html).not.toContain('srv20');
  });

  it('truncates values longer than 200 characters in both outputs', () => {
    const long = 'x'.repeat(500);
    const r = row({
      seq: 1,
      toolsAdded: [long],
      toolsChanged: [{ name: long, diff: [{ field: 'description', before: long, after: long }] }],
    });
    const unreachable = row({ seq: 2, kind: 'unreachable', detail: long });
    for (const out of [renderTrackerPage([{ alias: 'a' }], new Map([['a', [r, unreachable]]])), renderTrackerRss([r, unreachable])]) {
      expect(out).toMatch(/x{150}/);
      expect(out).not.toMatch(/x{201}/);
      expect(out).toContain('...');
    }
  });
});

describe('escapeMarkup', () => {
  it('output never contains raw markup characters', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (s) => {
        expect(escapeMarkup(s)).not.toMatch(/[<>"']/);
        expect(escapeMarkup(s)).not.toMatch(/&(?!amp;|lt;|gt;|quot;|#39;)/);
      }),
    );
  });
});
