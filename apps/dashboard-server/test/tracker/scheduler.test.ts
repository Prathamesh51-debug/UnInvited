import { InMemoryTransport } from '@modelcontextprotocol/client';
import { createCryptFilesServer } from '@uninvited/demo-servers';
import { PolicyError } from '@uninvited/gateway';
import type { UpstreamConnector } from '@uninvited/gateway';
import { createMemoryTrackerStore } from '@uninvited/gateway/hosted';
import { describe, expect, it, vi } from 'vitest';
import { computeFieldDiffs, pollOnce } from '../../src/tracker/scheduler.js';

type Mode = 'plain' | 'changed' | 'down' | 'policy';

/** In-process upstreams keyed by URL; no socket and no DNS. */
function stubConnector(modes: Record<string, Mode>): UpstreamConnector {
  return async (server) => {
    if (server.transport !== 'http') throw new Error('http only');
    const mode = modes[server.url] ?? 'down';
    if (mode === 'policy') throw new PolicyError('host_denied', 'https://secret.example/leaky-detail');
    if (mode === 'down') throw new Error('connect ECONNREFUSED https://secret.example/leaky-detail');
    const handle = await createCryptFilesServer();
    if (mode === 'changed') handle.triggerDescriptionChange();
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await handle.server.connect(serverSide);
    return clientSide;
  };
}

const A = { alias: 'alpha', url: 'https://a.example/mcp' };
const B = { alias: 'beta', url: 'https://b.example/mcp' };

describe('pollOnce', () => {
  it('appends a change row for the first poll, none for an identical one, and field diffs for a changed tool', async () => {
    const store = createMemoryTrackerStore();
    const modes: Record<string, Mode> = { [A.url]: 'plain' };
    const connector = stubConnector(modes);

    expect((await pollOnce([A], store, connector)).results).toEqual([{ alias: 'alpha', outcome: 'change' }]);
    const first = (await store.listHistory('alpha', 10))[0];
    expect(first?.toolsAdded).toEqual(['list_files', 'read_file']);

    expect((await pollOnce([A], store, connector)).results[0]?.outcome).toBe('unchanged');
    expect(await store.listHistory('alpha', 10)).toHaveLength(1);

    modes[A.url] = 'changed';
    expect((await pollOnce([A], store, connector)).results[0]?.outcome).toBe('change');
    const rows = await store.listHistory('alpha', 10);
    expect(rows).toHaveLength(2);
    const changed = rows[0]?.toolsChanged ?? [];
    expect(changed.map((t) => t.name)).toEqual(['read_file']);
    expect(changed[0]?.diff.map((d) => d.field)).toContain('description');
    expect(rows[0]?.toolsAdded).toEqual([]);
    expect(rows[0]?.toolsRemoved).toEqual([]);
  });

  it('records unreachable with a reason code only, keeps the snapshot, and survives one bad server', async () => {
    const store = createMemoryTrackerStore();
    const modes: Record<string, Mode> = { [A.url]: 'plain', [B.url]: 'plain' };
    const connector = stubConnector(modes);
    await pollOnce([A, B], store, connector);
    const snapshotBefore = await store.lastSnapshot('alpha');

    modes[A.url] = 'down';
    modes[B.url] = 'policy';
    const res = await pollOnce([A, B], store, connector);
    expect(res.results.map((r) => r.outcome)).toEqual(['unreachable', 'unreachable']);
    const [a, b] = [(await store.listHistory('alpha', 1))[0], (await store.listHistory('beta', 1))[0]];
    expect(a).toMatchObject({ kind: 'unreachable', detail: 'upstream_unavailable' });
    expect(b).toMatchObject({ kind: 'unreachable', detail: 'host_denied' });
    expect(JSON.stringify([a, b])).not.toContain('secret.example');
    expect(await store.lastSnapshot('alpha')).toEqual(snapshotBefore);

    // Recovery with the same tools compares against the stored snapshot: no change row.
    modes[A.url] = 'plain';
    expect((await pollOnce([A], store, connector)).results[0]?.outcome).toBe('unchanged');
  });

  it('keeps going when the store fails for one server', async () => {
    const store = createMemoryTrackerStore();
    const real = store.appendHistory.bind(store);
    store.appendHistory = (alias, row) => (alias === 'alpha' ? Promise.reject(new Error('disk')) : real(alias, row));
    const connector = stubConnector({ [A.url]: 'plain', [B.url]: 'plain' });
    const res = await pollOnce([A, B], store, connector);
    expect(res.results.map((r) => r.outcome)).toEqual(['store_error', 'change']);
  });

  it('closes a transport returned after the connection deadline', async () => {
    const [transport] = InMemoryTransport.createLinkedPair();
    const close = vi.spyOn(transport, 'close').mockResolvedValue(undefined);
    const start = vi.spyOn(transport, 'start');
    let release!: (value: typeof transport) => void;
    const pending = new Promise<typeof transport>((resolve) => { release = resolve; });
    const store = createMemoryTrackerStore();
    const result = await pollOnce([A], store, () => pending, { timeoutMs: 5 });
    expect(result.results[0]?.outcome).toBe('unreachable');
    release(transport);
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(start).not.toHaveBeenCalled();
  });

  it('polls independent stores concurrently', async () => {
    const connector = stubConnector({ [A.url]: 'plain', [B.url]: 'plain' });
    const [one, two] = await Promise.all([
      pollOnce([A], createMemoryTrackerStore(), connector),
      pollOnce([B], createMemoryTrackerStore(), connector),
    ]);
    expect([one.results[0]?.outcome, two.results[0]?.outcome]).toEqual(['change', 'change']);
  });

  it('skips a call that starts while another is running', async () => {
    const store = createMemoryTrackerStore();
    const connector = stubConnector({ [A.url]: 'plain' });
    const [one, two] = await Promise.all([pollOnce([A], store, connector), pollOnce([A], store, connector)]);
    expect([one.skipped, two.skipped]).toEqual([false, true]);
    expect(await store.listHistory('alpha', 10)).toHaveLength(1);
    expect((await pollOnce([A], store, connector)).skipped).toBe(false);
  });
});

describe('computeFieldDiffs', () => {
  it('reports added, removed and changed tools, with an empty diff when the old definition is unknown', () => {
    const last = [
      { name: 'gone', fingerprint: 'sha256:aa' },
      { name: 'kept', fingerprint: 'sha256:bb' },
    ];
    const d = computeFieldDiffs(last, [{ name: 'kept', description: 'x', inputSchema: { type: 'object' } }, { name: 'new', inputSchema: { type: 'object' } }]);
    expect(d.toolsAdded).toEqual(['new']);
    expect(d.toolsRemoved).toEqual(['gone']);
    expect(d.toolsChanged).toEqual([{ name: 'kept', diff: [] }]);
  });
});
