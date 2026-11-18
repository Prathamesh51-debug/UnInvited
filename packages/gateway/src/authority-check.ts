// Check 2 (authority): maps a tool call to a resource path and asks the authority whether the
// current invitation covers it. Fails closed. The token, session, and resource never reach
// results, logs, or errors.
import { randomBytes } from 'node:crypto';
import { createAuthority, loadRootPublicKey } from '@uninvited/authority';
import type { Authority } from '@uninvited/authority';
import type { GatewayConfig } from './config.js';
import type { AuthorityCheck, CallContext, CheckResult, ReasonCode } from './decision.js';

export const MAX_TOKEN_BYTES = 16 * 1024;
const SESSION_RE = /^[A-Za-z0-9_-]{8,64}$/;

type RootPublicKey = Parameters<Authority['parse']>[1];
type ParsedToken = ReturnType<Authority['parse']>;

export interface AuthorityDeps {
  authority: Authority;
  rootPublicKey: RootPublicKey;
  resources: GatewayConfig['resources'];
  getToken: () => string | undefined;
  session: string;
  now: () => Date;
}

function deny(reason: ReasonCode, blocks?: number): CheckResult {
  const authority: NonNullable<CheckResult['authority']> = { verdict: 'DENY', reason };
  if (blocks !== undefined) authority.blocks = blocks;
  return { verdict: 'DENY', reasons: [reason], authority };
}

export function createAuthorityCheck(d: AuthorityDeps): AuthorityCheck {
  let cached: { text: string; token: ParsedToken | undefined } | undefined;

  function parseToken(text: string): ParsedToken | undefined {
    if (cached !== undefined && cached.text === text) return cached.token;
    let token: ParsedToken | undefined;
    try {
      token = d.authority.parse(text, d.rootPublicKey);
    } catch {
      token = undefined;
    }
    cached = { text, token };
    return token;
  }

  return (ctx: CallContext): CheckResult => {
    const mapping = Object.hasOwn(d.resources, ctx.alias) ? d.resources[ctx.alias]?.[ctx.tool] : undefined;
    if (mapping === undefined || !Object.hasOwn(d.resources[ctx.alias] ?? {}, ctx.tool)) return deny('tool_unmapped');

    const args = ctx.args;
    const resource =
      typeof args === 'object' && args !== null && Object.hasOwn(args, mapping.arg)
        ? (args as Record<string, unknown>)[mapping.arg]
        : undefined;
    if (typeof resource !== 'string') return deny('resource_missing');

    const text = d.getToken();
    if (text === undefined || text === '') return deny('token_missing');
    if (Buffer.byteLength(text, 'utf8') > MAX_TOKEN_BYTES) return deny('token_invalid');
    const token = parseToken(text);
    if (token === undefined) return deny('token_invalid');

    const request: Parameters<Authority['authorize']>[1] = {
      server: ctx.alias,
      tool: ctx.tool,
      resource,
      session: d.session,
      now: d.now(),
    };
    if (ctx.fingerprint !== undefined) request.fingerprint = ctx.fingerprint;
    const r = d.authority.authorize(token, request);
    if (r.verdict === 'ALLOW') {
      return { verdict: 'ALLOW', reasons: [], authority: { verdict: 'ALLOW', reason: 'ok', blocks: r.blocks } };
    }
    const reason: ReasonCode =
      r.reason === 'resource_invalid' ? 'resource_invalid' : r.reason === 'logic' ? 'authority_denied' : 'authority_error';
    return deny(reason, r.blocks);
  };
}

/** Denies every call. Used when authority is required but cannot run. */
export function denyAllAuthority(reason: 'authority_unavailable'): AuthorityCheck {
  return () => deny(reason);
}

export async function setupAuthority(
  config: GatewayConfig,
  o: { env: NodeJS.ProcessEnv; keyDir: string; now?: () => Date },
): Promise<{ check: AuthorityCheck; session: string } | undefined> {
  if (config.authority === 'off') return undefined;

  const fromEnv = o.env['UNINVITED_SESSION'];
  const session = fromEnv !== undefined && SESSION_RE.test(fromEnv) ? fromEnv : randomBytes(16).toString('hex');
  const now = o.now ?? (() => new Date());

  try {
    const authority = await createAuthority({ now });
    const rootPublicKey = await loadRootPublicKey(authority.biscuit, o.keyDir);
    const token = o.env['UNINVITED_TOKEN'];
    const check = createAuthorityCheck({
      authority,
      rootPublicKey,
      resources: config.resources,
      getToken: () => token,
      session,
      now,
    });
    return { check, session };
  } catch {
    process.stderr.write('uninvited: authority unavailable (cannot load Biscuit or the root public key); denying all calls\n');
    return { check: denyAllAuthority('authority_unavailable'), session };
  }
}
