import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/client';
import { McpServer, localhostAllowedHostnames } from '@modelcontextprotocol/server';
import { createAuthority } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import fc from 'fast-check';
import * as z from 'zod/v4';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApprovalStore } from '../../src/approval/types.js';
import { errorResult, matchRoute } from '../../src/console/routes.js';
import { readJsonBody } from '../../src/console/http.js';
import { createHostedApprovals } from '../../src/hosted/approvals.js';
import { createHostedBackend, createHostedWorkspace } from '../../src/hosted/backend.js';
import { createHostedConsoleRoutes } from '../../src/hosted/console-routes.js';
import { deriveSubkeys, parseWorkspaceKey, verifyWorkspaceKey } from '../../src/hosted/crypto.js';
import type { Subkeys } from '../../src/hosted/crypto.js';
import { createMemoryWorkspaceStore } from '../../src/hosted/memory-store.js';
import type { WorkspaceStore } from '../../src/hosted/store.js';
import { createWorkspaceGateways } from '../../src/hosted/workspace-gateways.js';
import type { WorkspaceGateways } from '../../src/hosted/workspace-gateways.js';
import { createMcpHandler } from '../../src/http-serve.js';
import type { UpstreamConnector } from '../../src/upstream.js';

// The app-level router (apps/dashboard-server) cannot be imported from this package without a build or
// an alias, so this file serves the same pieces the app wires: the real hosted console route table,
// the real key check, `createMcpHandler` per workspace gateway, and `createHostedApprovals` over
// `gateways.approvals(id)`. Only the rate limiter, Host header allow-list and static files are left out.

const TIMEOUT_MS = 1_200_000;
const PUBLIC_IP = '93.184.216.34';
const SETTINGS = { rules: [{ tool: 'stub/read_file' }], holdMs: 60_000, graceMs: 60_000, maxPending: 10 };

const connector: UpstreamConnector = async () => {
  const server = new McpServer({ name: 'stub', version: '0' });
  server.registerTool('read_file', { description: 'Reads a file', inputSchema: z.object({ path: z.string() }) }, async () => ({
    content: [{ type: 'text', text: 'ok' }],
  }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.server.connect(b);
  return a as Transport;
};

interface Ws {
  id: string;
  key: string;
  secret: string;
  token: string;
  client: Client;
}

interface World {
  base: string;
  ws: Ws[];
  close(): Promise<void>;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** `sharedStore` is the deliberate mistake: every workspace's console reads workspace 0's approvals store. */
async function createWorld(count: number, authority: Authority, sharedStore: boolean): Promise<World> {
  const keys: Subkeys = deriveSubkeys(randomBytes(32).toString('base64'));
  const store: WorkspaceStore = createMemoryWorkspaceStore();
  const gateways: WorkspaceGateways = createWorkspaceGateways({ store, keys, authority, baseConnector: connector });
  const consoleRoutes = createHostedConsoleRoutes({});
  const ids: string[] = [];
  const approvalStoreFor = (id: string): ApprovalStore => gateways.approvals(sharedStore ? (ids[0] as string) : id);

  const makeBackend = (id: string) =>
    createHostedBackend({
      store,
      workspaceId: id,
      keys,
      authority,
      publicBaseUrl: 'https://uninvited.example.com',
      ephemeral: true,
      resolver: async () => [PUBLIC_IP],
      connector,
      events: gateways.events(id),
      approvals: createHostedApprovals({ workspaceId: id, data: store.scope(id), store: approvalStoreFor(id) }).port,
      onChange: (wid) => gateways.invalidate(wid),
    });

  const send = (res: ServerResponse, status: number, body: unknown): void => {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
    res.end(text);
  };

  async function consoleApi(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const m = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '');
    const parsed = m === null ? undefined : parseWorkspaceKey(m[1] as string);
    if (parsed === undefined) return send(res, 401, { error: 'unauthorized' });
    const rec = await store.find(parsed.id);
    if (rec === undefined) return send(res, 404, { error: 'not_found' });
    if (!verifyWorkspaceKey(keys, parsed.secret, rec.keyHash)) return send(res, 401, { error: 'unauthorized' });
    const method = req.method ?? 'GET';
    const { match } = matchRoute(consoleRoutes, method, `/api${path.slice('/api/ws'.length)}`);
    if (match === undefined) return send(res, 404, { error: 'not_found' });
    try {
      const body = match.route.method === 'GET' ? undefined : await readJsonBody(req);
      const result = await match.route.handler({
        backend: makeBackend(rec.id),
        params: match.params,
        query: new URL(req.url ?? '/', 'http://placeholder.invalid').searchParams,
        body,
        req,
        res,
      });
      if (result !== 'handled') send(res, result.status, result.body);
    } catch (err) {
      const e = errorResult(err);
      send(res, e.status, e.body);
    }
  }

  const http: HttpServer = createServer((req, res) => {
    void (async () => {
      const path = (req.url ?? '').split('?')[0] ?? '';
      if (path.startsWith('/api/ws/')) return consoleApi(req, res, path);
      const wid = /^\/mcp\/([^/]+)$/.exec(path)?.[1];
      const gateway = wid === undefined ? undefined : await gateways.get(wid);
      if (gateway === undefined) return send(res, 404, { error: 'not_found' });
      await createMcpHandler({ gateway, allowed: localhostAllowedHostnames(), rateOk: () => true })(req, res);
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;

  const ws: Ws[] = [];
  for (let i = 0; i < count; i++) {
    const created = (await createHostedWorkspace({ store, keys, authority, cap: 10 }))!;
    ids.push(created.id);
    const b = makeBackend(created.id);
    const added = await b.addHttpServer({ alias: 'stub', url: 'https://stub.example.com/mcp' });
    await b.approveIdentity('stub', added.identityId!);
    const tool = (await b.listTools('stub')).find((t) => t.name === 'read_file')!;
    await b.approveTool('stub', 'read_file', tool.fingerprint);
    await b.setResourceMapping('stub', 'read_file', 'path');
    const session = (await b.info()).hosted!.session;
    const inv = await b.createInvitation({ label: 'r', tools: ['stub__read_file'], prefixes: ['/case/42/'], expires: '1h', session });
    const client = new Client({ name: 'agent', version: '0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp/${created.id}`), {
        requestInit: { headers: { Authorization: `Bearer ${inv.token}` } },
      }),
    );
    ws.push({ id: created.id, key: created.key, secret: parseWorkspaceKey(created.key)!.secret, token: inv.token, client });
    const put = await api(base, 'PUT', '/api/ws/approvals/rules', created.key, SETTINGS);
    expect(put.status).toBe(200);
  }

  return {
    base,
    ws,
    async close() {
      for (const w of ws) await w.client.close().catch(() => undefined);
      http.closeAllConnections();
      await new Promise<void>((r) => http.close(() => r()));
      await gateways.close();
    },
  };
}

async function api(base: string, method: string, path: string, key: string, body?: unknown): Promise<{ status: number; json: any; text: string }> {
  const res = await fetch(base + path, {
    method,
    headers: { Authorization: `Bearer ${key}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, json, text };
}

interface Held {
  w: number;
  id: string;
  decided?: 'allow' | 'deny';
  crossed: boolean;
  settled: boolean;
  result?: { isError?: boolean };
  done: Promise<void>;
}

class Run {
  held: Held[] = [];
  counter = 0;
  violations: string[] = [];
  readonly world: World;
  constructor(world: World) {
    this.world = world;
  }

  fail(msg: string): void {
    this.violations.push(msg);
  }

  async listIds(w: number, key = this.world.ws[w]!.key): Promise<string[]> {
    const r = await api(this.world.base, 'GET', '/api/ws/approvals', key);
    if (r.status !== 200) {
      this.fail(`list for workspace ${w} answered ${r.status}`);
      return [];
    }
    return (r.json.pending as Array<{ id: string }>).map((p) => p.id);
  }

  async hold(w: number): Promise<void> {
    const known = new Set(await this.listIds(w));
    const entry: Held = { w, id: '', crossed: false, settled: false, done: Promise.resolve() };
    const path = `/case/42/file-${this.counter++}.md`;
    entry.done = this.world.ws[w]!.client
      .callTool({ name: 'stub__read_file', arguments: { path } })
      .then(
        (r) => {
          entry.settled = true;
          entry.result = r;
        },
        () => {
          entry.settled = true;
          entry.result = { isError: true };
        },
      );
    for (let i = 0; i < 250; i++) {
      const fresh = (await this.listIds(w)).filter((id) => !known.has(id));
      if (fresh.length > 0) {
        entry.id = fresh[0] as string;
        this.held.push(entry);
        return;
      }
      await sleep(20);
    }
    this.fail(`call in workspace ${w} never appeared in its own list`);
    this.held.push(entry);
  }

  /** Every listing shows only its own workspace's requests, and no undecided call has been released. */
  async check(): Promise<void> {
    for (let w = 0; w < this.world.ws.length; w++) {
      const ids = await this.listIds(w);
      for (const id of ids) {
        const owner = this.held.find((h) => h.id === id);
        if (owner === undefined) this.fail(`workspace ${w} lists request ${id} that it never held`);
        else if (owner.w !== w) this.fail(`workspace ${w} lists request ${id} held by workspace ${owner.w}`);
      }
      for (const h of this.held) {
        if (h.w !== w || h.decided !== undefined) continue;
        if (h.settled) this.fail(`undecided call ${h.id} in workspace ${w} was released or denied without a decision`);
        else if (h.id !== '' && !ids.includes(h.id)) this.fail(`undecided call ${h.id} vanished from workspace ${w}'s list`);
      }
    }
  }

  async finish(): Promise<void> {
    if (this.held.some((h) => h.crossed)) await sleep(300); // longer than the gate's 250 ms poll
    await this.check();
    const open = this.held.filter((h) => h.decided === undefined && h.id !== '');
    await Promise.all(
      open.map(async (h, i) => {
        const d = i % 2 === 0 ? 'allow' : 'deny';
        const r = await api(this.world.base, 'POST', `/api/ws/approvals/${h.id}/decision`, this.world.ws[h.w]!.key, { decision: d });
        if (r.status !== 200) this.fail(`owner decision on ${h.id} answered ${r.status}`);
        else h.decided = d;
      }),
    );
    await Promise.all(
      this.held.map((h) =>
        Promise.race([h.done, sleep(10_000)]).then(() => {
          if (!h.settled) this.fail(`call ${h.id} did not settle after its decision`);
          else if (h.decided === 'allow' && h.result?.isError === true) this.fail(`allowed call ${h.id} was denied`);
          else if (h.decided === 'deny' && h.result?.isError !== true) this.fail(`denied call ${h.id} was forwarded`);
        }),
      ),
    );
    for (let w = 0; w < this.world.ws.length; w++) {
      let ids: string[] = [];
      for (let i = 0; i < 40; i++) {
        ids = await this.listIds(w);
        if (ids.length === 0) break;
        await sleep(50);
      }
      if (ids.length > 0) this.fail(`workspace ${w} still lists ${ids.length} request(s) after all decisions`);
    }
  }

  /** Cleanup after a failure: decide whatever is still undecided so later runs start clean. */
  async abandon(): Promise<void> {
    await Promise.all(
      this.held
        .filter((h) => h.decided === undefined && h.id !== '')
        .map((h) => api(this.world.base, 'POST', `/api/ws/approvals/${h.id}/decision`, this.world.ws[h.w]!.key, { decision: 'deny' }).catch(() => undefined)),
    );
    await Promise.all(this.held.map((h) => Promise.race([h.done, sleep(5000)])));
  }
}

type Op =
  | { t: 'hold'; w: number }
  | { t: 'decide'; actor: number; target: number; d: 'allow' | 'deny' }
  | { t: 'guess'; actor: number; id: string; d: 'allow' | 'deny' }
  | { t: 'badkey'; victim: number; actor: number; target: number }
  | { t: 'cross'; from: number; to: number };

const wArb = fc.nat(5);
const decisionArb = fc.constantFrom<'allow' | 'deny'>('allow', 'deny');
const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ t: fc.constant('hold' as const), w: wArb }) },
  { weight: 4, arbitrary: fc.record({ t: fc.constant('decide' as const), actor: wArb, target: fc.nat(20), d: decisionArb }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('guess' as const), actor: wArb, id: fc.stringMatching(/^[0-9a-f]{32}$/), d: decisionArb }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('badkey' as const), victim: wArb, actor: wArb, target: fc.nat(20) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('cross' as const), from: wArb, to: wArb }) },
);
const scenarioArb = fc.record({ count: fc.constantFrom(2, 3), ops: fc.array(opArb, { maxLength: 9 }) });

async function apply(run: Run, count: number, op: Op): Promise<void> {
  const world = run.world;
  const decide = (key: string, id: string, d: string) => api(world.base, 'POST', `/api/ws/approvals/${id}/decision`, key, { decision: d });
  switch (op.t) {
    case 'hold': {
      if (run.held.filter((h) => h.w === op.w % count && h.decided === undefined).length >= 4) return;
      return run.hold(op.w % count);
    }
    case 'decide': {
      const actor = op.actor % count;
      if (run.held.length === 0) return;
      const h = run.held[op.target % run.held.length] as Held;
      if (h.id === '') return;
      if (actor === h.w) {
        if (h.decided !== undefined) return;
        const r = await decide(world.ws[actor]!.key, h.id, op.d);
        if (r.status !== 200) run.fail(`owner decision on ${h.id} answered ${r.status}`);
        else h.decided = op.d;
      } else {
        h.crossed = true;
        const r = await decide(world.ws[actor]!.key, h.id, op.d);
        if (r.status !== 404 || r.json?.error !== 'not_found') run.fail(`workspace ${actor} deciding ${h.id} of workspace ${h.w} answered ${r.status}`);
      }
      return;
    }
    case 'guess': {
      const r = await decide(world.ws[op.actor % count]!.key, op.id, op.d);
      if (r.status !== 404) run.fail(`guessed id answered ${r.status}`);
      return;
    }
    case 'badkey': {
      const victim = op.victim % count;
      const actor = op.actor % count;
      if (victim === actor) return;
      // The victim's id with another workspace's secret.
      const forged = `uiw1.${world.ws[victim]!.id}.${world.ws[actor]!.secret}`;
      const list = await api(world.base, 'GET', '/api/ws/approvals', forged);
      if (list.status !== 401 || list.text.includes('"pending"')) run.fail(`forged key listing answered ${list.status}`);
      const h = run.held.length === 0 ? undefined : (run.held[op.target % run.held.length] as Held);
      if (h !== undefined && h.id !== '') {
        h.crossed = true;
        const r = await decide(forged, h.id, 'allow');
        if (r.status !== 401) run.fail(`forged key decision answered ${r.status}`);
      }
      return;
    }
    case 'cross': {
      const from = op.from % count;
      const to = op.to % count;
      if (from === to) return;
      // An invitation signed for one workspace, presented to another: never forwarded, never held there.
      const c = new Client({ name: 'cross', version: '0' });
      try {
        await c.connect(
          new StreamableHTTPClientTransport(new URL(`${world.base}/mcp/${world.ws[to]!.id}`), {
            requestInit: { headers: { Authorization: `Bearer ${world.ws[from]!.token}` } },
          }),
        );
        const r = await c.callTool({ name: 'stub__read_file', arguments: { path: '/case/42/cross.md' } });
        if (r.isError !== true) run.fail(`workspace ${to} forwarded a call carrying workspace ${from}'s invitation`);
      } catch {
        // a transport-level denial is also a denial
      } finally {
        await c.close().catch(() => undefined);
      }
      return;
    }
  }
}

describe('human-approval workspace isolation (hosted routes)', () => {
  let authority: Authority;
  let world: World;

  beforeAll(async () => {
    authority = await createAuthority({});
    world = await createWorld(3, authority, false);
  }, TIMEOUT_MS);

  afterAll(async () => {
    await world.close();
  });

  // Feature: human-approval, Property 3: Approval for one workspace never releases a call in another
  // **Validates: Requirements 7.2, 7.3, 9.2**
  it(
    'Property 3: a decision in one workspace never releases or reveals a call in another',
    async () => {
      await fc.assert(
        fc.asyncProperty(scenarioArb, async ({ count, ops }) => {
          const run = new Run(world);
          try {
            for (const op of ops) {
              await apply(run, count, op);
              await run.check();
              expect(run.violations).toEqual([]);
            }
            await run.finish();
            expect(run.violations).toEqual([]);
          } finally {
            await run.abandon();
          }
        }),
      );
    },
    TIMEOUT_MS,
  );

  it(
    'the check detects a mistakenly shared approvals store',
    async () => {
      const shared = await createWorld(2, authority, true);
      const run = new Run(shared);
      try {
        await run.hold(0);
        await run.check();
        expect(run.violations.some((v) => v.includes('lists request'))).toBe(true);
      } finally {
        await run.abandon();
        await shared.close();
      }
    },
    TIMEOUT_MS,
  );
});
