import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { createCryptFilesServer } from '@uninvited/demo-servers';
import type { UpstreamConnector } from '@uninvited/gateway';
import { createSqliteTrackerStore } from '@uninvited/gateway/hosted';
import type { TrackerHistoryStore } from '@uninvited/gateway/hosted';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadTrackerConfig } from '../../src/tracker/config.js';
import { pollOnce } from '../../src/tracker/scheduler.js';
import { FIRST_POLL_DELAY_MS, startTracker } from '../../src/tracker/start.js';

type Mode = 'plain' | 'changed' | 'down';

/** Stub connector: in-process upstreams keyed by URL, no socket, no DNS. Counts connects per URL. */
function stub(modes: Record<string, Mode>): { connector: UpstreamConnector; connects: Record<string, number> } {
  const connects: Record<string, number> = {};
  const connector: UpstreamConnector = async (server) => {
    if (server.transport !== 'http') throw new Error('http only');
    connects[server.url] = (connects[server.url] ?? 0) + 1;
    const mode = modes[server.url] ?? 'down';
    if (mode === 'down') throw new Error('connect ECONNREFUSED');
    const handle = await createCryptFilesServer();
    if (mode === 'changed') handle.triggerDescriptionChange();
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await handle.server.connect(serverSide);
    return clientSide;
  };
  return { connector, connects };
}

/** Real I/O inside a poll needs real turns of the event loop; fake timers only fire the ticks. */
const until = async (cond: () => boolean): Promise<void> => {
  const deadline = Date.now() + 10_000;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setImmediate(r));
};

const A = { alias: 'alpha', url: 'https://a.example/mcp' };
const B = { alias: 'beta', url: 'https://b.example/mcp' };
const C = { alias: 'gamma', url: 'https://c.example/mcp' };

let dir: string;
let dbPath: string;
const opened: TrackerHistoryStore[] = [];
const open = (): TrackerHistoryStore => {
  const s = createSqliteTrackerStore(dbPath);
  opened.push(s);
  return s;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tracker-int-'));
  dbPath = join(dir, 'data', 'tracker.sqlite');
});
afterEach(async () => {
  vi.useRealTimers();
  for (const s of opened.splice(0)) await s.close().catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
});

describe('scheduler with a real SQLite store', () => {
  it('keeps history and snapshot across a restart and records no false change', async () => {
    const modes: Record<string, Mode> = { [A.url]: 'plain' };
    const { connector } = stub(modes);

    const first = open();
    expect((await pollOnce([A], first, connector)).results[0]?.outcome).toBe('change');
    const snapshot = await first.lastSnapshot('alpha');
    expect(snapshot?.map((e) => e.name)).toEqual(['list_files', 'read_file']);
    await first.close();

    const second = open(); // restart: new handle, empty in-memory tool cache
    expect(await second.lastSnapshot('alpha')).toEqual(snapshot);
    expect(await second.listHistory('alpha', 10)).toHaveLength(1);
    expect((await pollOnce([A], second, connector)).results[0]?.outcome).toBe('unchanged');
    expect(await second.listHistory('alpha', 10)).toHaveLength(1);

    // A real change after the restart is still detected, with no old definition to diff against.
    modes[A.url] = 'changed';
    expect((await pollOnce([A], second, connector)).results[0]?.outcome).toBe('change');
    const rows = await second.listHistory('alpha', 10);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.toolsChanged?.map((t) => t.name)).toEqual(['read_file']);
  });

  it('records one failing server without disturbing the others, and keeps its snapshot', async () => {
    const modes: Record<string, Mode> = { [A.url]: 'plain', [B.url]: 'plain', [C.url]: 'plain' };
    const { connector } = stub(modes);
    const store = open();
    await pollOnce([A, B, C], store, connector);
    const betaSnapshot = await store.lastSnapshot('beta');

    modes[B.url] = 'down';
    modes[C.url] = 'changed';
    const res = await pollOnce([A, B, C], store, connector);
    expect(res.results).toEqual([
      { alias: 'alpha', outcome: 'unchanged' },
      { alias: 'beta', outcome: 'unreachable' },
      { alias: 'gamma', outcome: 'change' },
    ]);
    expect(await store.listHistory('alpha', 10)).toHaveLength(1);
    expect((await store.listHistory('beta', 10))[0]).toMatchObject({ kind: 'unreachable', detail: 'upstream_unavailable' });
    expect(await store.lastSnapshot('beta')).toEqual(betaSnapshot);
    expect(await store.listHistory('gamma', 10)).toHaveLength(2);
  });
});

describe('startTracker interval ticks with a real SQLite store', () => {
  it('drives repeated polls: first poll adds history, later ticks add rows only on a change', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const modes: Record<string, Mode> = { [A.url]: 'plain', [B.url]: 'down' };
    const { connector, connects } = stub(modes);
    const store = open();
    const config = loadTrackerConfig({
      TRACKER_SERVERS: JSON.stringify([A, B]),
      TRACKER_INTERVAL_MS: '60000',
    });
    let polls = 0;
    const handle = startTracker({ config, store, connector, onPoll: () => polls++ });
    expect(handle).toBeDefined();

    await vi.advanceTimersByTimeAsync(FIRST_POLL_DELAY_MS + 1);
    await until(() => polls >= 1);
    expect(polls).toBe(1);
    expect(await store.listHistory('alpha', 10)).toHaveLength(1);
    expect((await store.listHistory('beta', 10)).map((r) => r.kind)).toEqual(['unreachable']);

    await vi.advanceTimersByTimeAsync(config.intervalMs - FIRST_POLL_DELAY_MS); // first interval tick
    await until(() => polls >= 2);
    expect(polls).toBe(2);
    expect(await store.listHistory('alpha', 10)).toHaveLength(1);
    expect(await store.listHistory('beta', 10)).toHaveLength(2);

    modes[A.url] = 'changed';
    await vi.advanceTimersByTimeAsync(config.intervalMs);
    await until(() => polls >= 3);
    expect(polls).toBe(3);
    expect(await store.listHistory('alpha', 10)).toHaveLength(2);
    expect(connects[A.url]).toBe(3);

    handle?.stop();
    await vi.advanceTimersByTimeAsync(config.intervalMs * 2);
    expect(polls).toBe(3);
  });
});
