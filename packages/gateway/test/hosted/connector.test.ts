import { readFileSync } from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import type { Server } from 'node:https';
import { createServer as createNetServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { Client } from '@modelcontextprotocol/client';
import { McpServer, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { afterEach, describe, expect, it } from 'vitest';
import { createHostedConnector } from '../../src/hosted/connector.js';
import type { HttpsRequestImpl } from '../../src/hosted/connector.js';
import { createHostedPolicy } from '../../src/hosted/policy.js';
import type { HostedUpstreamPolicy } from '../../src/hosted/policy.js';
import { testOnlyAllowAddress } from '../../src/hosted/test-support.js';
import { PolicyError } from '../../src/upstream-policy.js';
import { selfSignedCert } from './tls-fixture.js';

const NAME = 'mcp.example.test';
const { cert, key } = selfSignedCert(NAME);

/** The hosted policy, except the test server's random port and loopback-free name are accepted. */
const testPolicy = (over: Partial<HostedUpstreamPolicy> = {}): HostedUpstreamPolicy => {
  const real = createHostedPolicy();
  return { ...real, checkUrl: () => undefined, parseUrl: (t) => new URL(t), ...over };
};

interface Fixture {
  server: Server;
  port: number;
  seen: { sni: (string | false | null | undefined)[]; host: (string | undefined)[]; remote: (string | undefined)[] };
  mode: { redirect?: boolean; big?: boolean };
}

const open: Server[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); })));
});

async function startServer(mode: Fixture['mode'] = {}): Promise<Fixture> {
  const seen: Fixture['seen'] = { sni: [], host: [], remote: [] };
  const mcp = new McpServer({ name: 'tls-demo', version: '1.0.0' });
  mcp.registerTool('ping', { description: 'ping', inputSchema: z.object({}) }, async () => ({ content: [{ type: 'text', text: 'pong' }] }));
  const server = createHttpsServer({ cert, key }, (req, res) => {
    seen.host.push(req.headers.host);
    seen.remote.push(req.socket.remoteAddress);
    seen.sni.push((req.socket as TLSSocket).servername);
    if (mode.redirect) {
      res.writeHead(302, { location: 'https://127.0.0.1/elsewhere' }).end();
      return;
    }
    if (mode.big) {
      res.writeHead(200, { 'content-type': 'text/plain' }).end('x'.repeat(5000));
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      void (async () => {
        const body = Buffer.concat(chunks).toString('utf8');
        const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        const m = new McpServer({ name: 'tls-demo', version: '1.0.0' });
        m.registerTool('ping', { description: 'ping', inputSchema: z.object({}) }, async () => ({ content: [{ type: 'text', text: 'pong' }] }));
        await m.connect(transport);
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
        const r = await transport.handleRequest(
          new Request(`https://${req.headers.host}${req.url}`, { method: req.method ?? 'POST', headers, body: req.method === 'POST' ? body : undefined }),
        );
        res.writeHead(r.status, Object.fromEntries(r.headers));
        res.end(Buffer.from(await r.arrayBuffer()));
      })();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  open.push(server);
  void mcp;
  return { server, port: (server.address() as AddressInfo).port, seen, mode };
}

const serverCfg = (port: number) => ({ alias: 'u', transport: 'http' as const, url: `https://${NAME}:${port}/mcp` });

describe('hosted connector', () => {
  it('resolves once, connects to the vetted IP, and keeps SNI, Host, and certificate checks for the name', async () => {
    const fx = await startServer();
    let calls = 0;
    const resolver = async (): Promise<string[]> => (++calls === 1 ? ['127.0.0.1'] : ['10.0.0.9']);
    const connector = createHostedConnector({
      policy: testPolicy(),
      resolver,
      classify: testOnlyAllowAddress(['127.0.0.1']),
      tlsOptions: { ca: cert },
    });
    const client = new Client({ name: 't', version: '0' });
    await client.connect(await connector(serverCfg(fx.port), '.'));
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toEqual(['ping']);
    await client.close();
    expect(calls).toBe(1);
    expect(fx.seen.remote.length).toBeGreaterThan(1); // several requests, one resolution
    expect(new Set(fx.seen.sni)).toEqual(new Set([NAME]));
    expect(new Set(fx.seen.host)).toEqual(new Set([`${NAME}:${fx.port}`]));
  });

  it('fails TLS verification when the certificate is not trusted for the name', async () => {
    const fx = await startServer();
    const connector = createHostedConnector({
      policy: testPolicy(),
      resolver: async () => ['127.0.0.1'],
      classify: testOnlyAllowAddress(['127.0.0.1']),
      tlsOptions: { ca: selfSignedCert(NAME).cert }, // a different self-signed root
    });
    const client = new Client({ name: 't', version: '0' });
    await expect(client.connect(await connector(serverCfg(fx.port), '.'))).rejects.toThrow();
    expect(fx.seen.host).toEqual([]);
  });

  it('denies when any answer is reserved and never issues a request', async () => {
    let requests = 0;
    const requestImpl: HttpsRequestImpl = () => {
      requests++;
      throw new Error('must not be called');
    };
    for (const answers of [['93.184.216.34', '10.0.0.1'], ['169.254.169.254'], ['::1'], []]) {
      const connector = createHostedConnector({ policy: testPolicy(), resolver: async () => answers, requestImpl });
      await expect(connector(serverCfg(443), '.')).rejects.toMatchObject({ reason: 'host_denied' });
    }
    expect(requests).toBe(0);
  });

  it('parses the raw URL text through policy.parseUrl and refuses stdio', async () => {
    const connector = createHostedConnector({ resolver: async () => ['93.184.216.34'] });
    await expect(connector({ alias: 'u', transport: 'http', url: 'https://2130706433/mcp' }, '.')).rejects.toBeInstanceOf(PolicyError);
    await expect(connector({ alias: 'u', transport: 'http', url: 'http://example.org/mcp' }, '.')).rejects.toBeInstanceOf(PolicyError);
    await expect(connector({ alias: 's', transport: 'stdio', command: 'node', args: [] }, '.')).rejects.toBeInstanceOf(PolicyError);
  });

  it('does not follow a 3xx response', async () => {
    const fx = await startServer({ redirect: true });
    const connector = createHostedConnector({
      policy: testPolicy(),
      resolver: async () => ['127.0.0.1'],
      classify: testOnlyAllowAddress(['127.0.0.1']),
      tlsOptions: { ca: cert },
    });
    const client = new Client({ name: 't', version: '0' });
    await expect(client.connect(await connector(serverCfg(fx.port), '.'))).rejects.toThrow();
    expect(fx.seen.host).toHaveLength(1); // one request, no second hop
  });

  it('enforces the response size cap', async () => {
    const fx = await startServer({ big: true });
    const connector = createHostedConnector({
      policy: testPolicy({ maxResponseBytes: 1000 }),
      resolver: async () => ['127.0.0.1'],
      classify: testOnlyAllowAddress(['127.0.0.1']),
      tlsOptions: { ca: cert },
    });
    const transport = await connector(serverCfg(fx.port), '.');
    const client = new Client({ name: 't', version: '0' });
    await expect(client.connect(transport)).rejects.toThrow();
  });

  it('times out when the upstream never answers the handshake', async () => {
    const silent = createNetServer(() => undefined); // accepts, never speaks
    await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r));
    try {
      const port = (silent.address() as AddressInfo).port;
      const connector = createHostedConnector({
        policy: testPolicy({ connectTimeoutMs: 100 }),
        resolver: async () => ['127.0.0.1'],
        classify: testOnlyAllowAddress(['127.0.0.1']),
        tlsOptions: { ca: cert },
      });
      const client = new Client({ name: 't', version: '0' });
      await expect(client.connect(await connector(serverCfg(port), '.'))).rejects.toThrow();
    } finally {
      silent.close();
    }
  }, 10000);
});

describe('connector.ts hygiene', () => {
  it('reads no process.env and imports no test-support', () => {
    const src = readFileSync(new URL('../../src/hosted/connector.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/process\.env/);
    expect(src).not.toMatch(/test-support/);
  });
});

void (undefined as unknown as Socket);
