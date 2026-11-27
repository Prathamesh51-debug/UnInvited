import { request as httpsRequest } from 'node:https';
import type { RequestOptions } from 'node:https';
import type { IncomingMessage } from 'node:http';
import type { ClientRequest } from 'node:http';
import { lookup as dnsLookup } from 'node:dns/promises';
import { Readable } from 'node:stream';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/client';
import type { HttpServerConfig } from '../config.js';
import { PolicyError } from '../upstream-policy.js';
import { policedFetch, resolveHeaders } from '../upstream.js';
import type { UpstreamConnector, UpstreamServer } from '../upstream.js';
import { createHostedPolicy } from './policy.js';
import type { HostedUpstreamPolicy } from './policy.js';
import { classifyAddress } from './ssrf.js';
import type { AddressVerdict } from './ssrf.js';

/**
 * Hosted connector. One DNS resolution per connection, every answer vetted, then every request of
 * that connection goes to the first vetted address through node:https.
 *
 * Why node:https and not fetch: Node 24's global fetch is undici, which accepts a pinned
 * `dispatcher` only as an object from the `undici` package. That package is not resolvable from
 * user code here (`require('undici')` throws MODULE_NOT_FOUND) and adding it is out of scope, so
 * pinning uses `https.request({ host: <ip>, servername: <name>, lookup: <fixed> })`. node:https
 * reads no proxy environment variables, and it follows no redirects.
 *
 * Reads no environment variables except through the injected `env`.
 */

export type HostedResolver = (hostname: string) => Promise<readonly string[]>;
export type HttpsRequestImpl = (options: RequestOptions, callback: (res: IncomingMessage) => void) => ClientRequest;

export interface HostedConnectorDeps {
  policy?: HostedUpstreamPolicy;
  /** Returns every A and AAAA answer for the name. Called once per connect. */
  resolver?: HostedResolver;
  /** Classifier for each answer. Default `classifyAddress`; tests pass `testOnlyAllowAddress([...])`. */
  classify?: (ip: string) => AddressVerdict;
  requestImpl?: HttpsRequestImpl;
  /** Options merged into every request, for example `ca` in tests. Never set `host`, `servername`, or `lookup`. */
  tlsOptions?: { ca?: RequestOptions['ca'] };
  /** Environment used to resolve `env:NAME` header values. Default is empty. */
  env?: NodeJS.ProcessEnv;
}

export const defaultResolver: HostedResolver = async (hostname) => {
  const answers = await dnsLookup(hostname, { all: true, verbatim: true });
  return answers.map((a) => a.address);
};

function toHeaderMap(h: ConstructorParameters<typeof Headers>[0]): Record<string, string> {
  const out: Record<string, string> = {};
  if (h === undefined) return out;
  new Headers(h).forEach((value, name) => {
    out[name.toLowerCase()] = value;
  });
  return out;
}

const NULL_BODY = new Set([101, 204, 205, 304]);

/** A fetch whose sockets always go to `ip`, with SNI and Host set to the original name. Redirects are returned, not followed. */
function pinnedFetch(ip: string, family: 4 | 6, policy: HostedUpstreamPolicy, impl: HttpsRequestImpl, extra: { ca?: RequestOptions['ca'] }): typeof fetch {
  return (input, init) =>
    new Promise<Response>((resolve, reject) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      if (url.protocol !== 'https:') {
        reject(new PolicyError('scheme_denied', 'hosted upstream URL must use https'));
        return;
      }
      const headers = toHeaderMap(init?.headers);
      headers['host'] = url.host;
      let payload: Buffer | undefined;
      const body = init?.body;
      if (typeof body === 'string') payload = Buffer.from(body, 'utf8');
      else if (body instanceof Uint8Array) payload = Buffer.from(body);
      else if (body !== undefined && body !== null) {
        reject(new TypeError('unsupported request body type'));
        return;
      }
      if (payload !== undefined) headers['content-length'] = String(payload.length);
      const req = impl(
        {
          ...extra,
          host: ip,
          port: url.port === '' ? 443 : Number(url.port),
          method: init?.method ?? 'GET',
          path: `${url.pathname}${url.search}`,
          headers,
          servername: url.hostname,
          agent: false,
          signal: init?.signal ?? undefined,
          // Never resolve again: whatever the socket layer asks for gets the vetted address.
          lookup: (_name, _opts, cb) => {
            (cb as (err: null, address: string, family: number) => void)(null, ip, family);
          },
        },
        (res) => {
          const status = res.statusCode ?? 502;
          const out = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (v === undefined) continue;
            if (Array.isArray(v)) for (const item of v) out.append(k, item);
            else out.set(k, v);
          }
          if (NULL_BODY.has(status)) {
            res.resume();
            resolve(new Response(null, { status, headers: out }));
            return;
          }
          res.setTimeout(policy.responseTimeoutMs, () =>
            res.destroy(new PolicyError('response_timeout', 'upstream response timed out')),
          );
          resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { status, headers: out }));
        },
      );
      req.setTimeout(policy.responseTimeoutMs, () => req.destroy(new PolicyError('response_timeout', 'upstream response timed out')));
      req.on('error', reject);
      req.end(payload);
    });
}

/** Parses the URL through the policy, resolves once, vets every answer, and returns a fetch pinned to the first answer. */
function createVetter(deps: HostedConnectorDeps): (rawUrl: string) => Promise<{ url: URL; fetch: typeof fetch }> {
  const policy = deps.policy ?? createHostedPolicy();
  const resolver = deps.resolver ?? defaultResolver;
  const classify = deps.classify ?? classifyAddress;
  const impl: HttpsRequestImpl = deps.requestImpl ?? ((o, cb) => httpsRequest(o, cb));
  const extra = deps.tlsOptions ?? {};
  return async (rawUrl) => {
    const url = policy.parseUrl(rawUrl);
    const hostname = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
    const addrs = await resolver(hostname); // the only resolution for this connection
    if (addrs.length === 0) throw new PolicyError('host_denied', 'upstream host did not resolve');
    for (const a of addrs) {
      if (!classify(a).allowed) throw new PolicyError('host_denied', 'upstream host resolves to a disallowed address');
    }
    const ip = addrs[0] as string;
    return { url, fetch: policedFetch(policy, pinnedFetch(ip, ip.includes(':') ? 6 : 4, policy, impl, extra)) };
  };
}

/** `http` servers only (stdio is refused). The URL is parsed from its raw text through `policy.parseUrl`. */
export function createHostedConnector(deps: HostedConnectorDeps = {}): UpstreamConnector {
  const vet = createVetter(deps);
  return async (server: UpstreamServer): Promise<Transport> => {
    if (server.transport !== 'http') throw new PolicyError('scheme_denied', 'hosted mode does not run stdio upstreams');
    const { url, fetch: pinned } = await vet((server as HttpServerConfig).url);
    const headers = resolveHeaders(server.headers, deps.env ?? {});
    return new StreamableHTTPClientTransport(url, { requestInit: { headers }, fetch: pinned });
  };
}

/**
 * Seam for outbound POSTs (webhook delivery) through the same vetting and pinning as the connector.
 * Each call parses the URL through the policy, resolves once, vets every answer, and sends to the
 * vetted address only. Redirects are returned, not followed. Rejects with PolicyError when denied.
 */
export function createHostedFetch(deps: HostedConnectorDeps = {}): typeof fetch {
  const vet = createVetter(deps);
  return async (input, init) => {
    const raw = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
    const { fetch: pinned } = await vet(raw);
    return pinned(input, init);
  };
}
