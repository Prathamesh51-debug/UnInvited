// Invitations: Biscuit tokens that the root key signs (invite), holders can only narrow (narrow),
// and the gateway checks on every tools/call (authorize). Values reach Datalog only as bound
// parameters of constant code text (security invariant 10), with an empty scope-parameter map.
import type { Biscuit, PrivateKey, PublicKey } from '@biscuit-auth/biscuit-wasm';
import { loadBiscuit } from './biscuit-loader.js';
import type { BiscuitModule } from './biscuit-loader.js';
import { normalizePrefix, normalizeResource } from './normalize.js';

export interface InviteSpec {
  tools: readonly string[];
  resourcePrefixes: readonly string[];
  expiresAt: Date;
  session?: string;
  fingerprints?: Readonly<Record<string, string>>;
}

export interface NarrowSpec {
  tools?: readonly string[];
  resourcePrefixes?: readonly string[];
  expiresAt?: Date;
  fingerprints?: Readonly<Record<string, string>>;
  session?: string;
  delegatedTo?: string;
}

export interface AuthzRequest {
  server: string;
  tool: string;
  resource: string;
  fingerprint?: string;
  session?: string;
  now: Date;
}

export type AuthorizeReason = 'ok' | 'logic' | 'error' | 'resource_invalid' | 'request_invalid';

export interface AuthorizeResult {
  verdict: 'ALLOW' | 'DENY';
  reason: AuthorizeReason;
  detail?: string;
  matchedPolicy?: number;
  blocks: number;
}

export type InvitationErrorCode =
  | 'tools_invalid'
  | 'prefix_invalid'
  | 'expiry_invalid'
  | 'fingerprint_invalid'
  | 'session_invalid'
  | 'spec_empty'
  | 'token_invalid'
  | 'too_many';

export class InvitationError extends Error {
  readonly code: InvitationErrorCode;
  constructor(code: InvitationErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'InvitationError';
    this.code = code;
  }
}

export interface Invitation {
  readonly raw: Biscuit;
  readonly blocks: number;
}

export interface Authority {
  invite(rootKey: PrivateKey, spec: InviteSpec): Invitation;
  narrow(token: Invitation, spec: NarrowSpec): Invitation;
  authorize(token: Invitation, request: AuthzRequest): AuthorizeResult;
  serialize(token: Invitation): string;
  parse(text: string, rootPublicKey: PublicKey): Invitation;
  readonly biscuit: BiscuitModule;
}

const TOOL_ENTRY = /^([a-z][a-z0-9]{0,15})__([A-Za-z0-9_.-]{1,100})$/;
const SERVER_RE = /^[a-z][a-z0-9]{0,15}$/;
const TOOL_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const SESSION_RE = /^[A-Za-z0-9_-]{8,64}$/;
const FINGERPRINT_RE = /^sha256:[0-9a-f]{64}$/;
const LABEL_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_TOOLS = 64;
const MAX_PREFIXES = 16;
const MAX_FINGERPRINTS = 64;
const MAX_EXPIRY_MS = 365 * 24 * 60 * 60 * 1000;
const MAX_DETAIL_LENGTH = 300;

interface Pair {
  alias: string;
  tool: string;
}

class Code {
  private lines: string[] = [];
  private params: Record<string, string | number> = {};
  private n = 0;

  /** Adds a constant code line; `values` are bound to its `{}` placeholders in order. */
  add(template: string, ...values: Array<string | number>): void {
    let i = 0;
    const text = template.replace(/\{\}/g, () => {
      const name = `p${this.n++}`;
      this.params[name] = values[i++] as string | number;
      return `{${name}}`;
    });
    this.lines.push(text);
  }

  get text(): string {
    return this.lines.join('\n');
  }

  get values(): Record<string, string | number> {
    return this.params;
  }
}

function splitTool(entry: string): Pair {
  const m = TOOL_ENTRY.exec(entry);
  if (!m) throw new InvitationError('tools_invalid');
  return { alias: m[1] as string, tool: m[2] as string };
}

function checkTools(tools: readonly string[]): Pair[] {
  if (tools.length === 0) throw new InvitationError('tools_invalid');
  if (tools.length > MAX_TOOLS) throw new InvitationError('too_many');
  return tools.map(splitTool);
}

function checkPrefixes(prefixes: readonly string[]): void {
  if (prefixes.length === 0) throw new InvitationError('prefix_invalid');
  if (prefixes.length > MAX_PREFIXES) throw new InvitationError('too_many');
  for (const p of prefixes) {
    if (typeof p !== 'string' || !normalizePrefix(p).ok) throw new InvitationError('prefix_invalid');
  }
}

function checkFingerprints(fps: Readonly<Record<string, string>>): Array<[Pair, string]> {
  const entries = Object.entries(fps);
  if (entries.length === 0) throw new InvitationError('fingerprint_invalid');
  if (entries.length > MAX_FINGERPRINTS) throw new InvitationError('too_many');
  return entries.map(([key, fp]) => {
    const m = TOOL_ENTRY.exec(key);
    if (!m || typeof fp !== 'string' || !FINGERPRINT_RE.test(fp)) throw new InvitationError('fingerprint_invalid');
    return [{ alias: m[1] as string, tool: m[2] as string }, fp];
  });
}

function checkSession(session: string): void {
  if (typeof session !== 'string' || !SESSION_RE.test(session)) throw new InvitationError('session_invalid');
}

function checkExpiry(expiresAt: Date, now: Date): number {
  const ms = expiresAt instanceof Date ? expiresAt.getTime() : Number.NaN;
  if (!Number.isFinite(ms) || ms <= now.getTime() || ms > now.getTime() + MAX_EXPIRY_MS) {
    throw new InvitationError('expiry_invalid');
  }
  return Math.floor(ms / 1000);
}

function describeError(error: unknown): string {
  let text: string;
  try {
    if (error instanceof Error) text = `${error.name}: ${error.message}`;
    else text = JSON.stringify(error) ?? String(error);
  } catch {
    text = 'thrown value could not be printed';
  }
  return text.length > MAX_DETAIL_LENGTH ? `${text.slice(0, MAX_DETAIL_LENGTH)}...` : text;
}

/** Only a Biscuit logic refusal counts as 'logic'; every other thrown value is 'error'. */
function isLogicFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('FailedLogic' in error)) return false;
  const logic: unknown = error.FailedLogic;
  return typeof logic === 'object' && logic !== null && ('Unauthorized' in logic || 'NoMatchingPolicy' in logic);
}

export async function createAuthority(
  options: { now?: () => Date; limitMicros?: number } = {},
): Promise<Authority> {
  const biscuit = await loadBiscuit();
  const nowFn = options.now ?? (() => new Date());
  const limits = { max_time_micro: options.limitMicros ?? 1_000_000 };

  const wrap = (raw: Biscuit): Invitation => ({ raw, blocks: Math.max(0, raw.countBlocks() - 1) });

  function invite(rootKey: PrivateKey, spec: InviteSpec): Invitation {
    const pairs = checkTools(spec.tools);
    checkPrefixes(spec.resourcePrefixes);
    const expires = checkExpiry(spec.expiresAt, nowFn());
    const fps = spec.fingerprints === undefined ? undefined : checkFingerprints(spec.fingerprints);
    if (spec.session !== undefined) checkSession(spec.session);

    const code = new Code();
    for (const p of pairs) code.add('right({}, {});', p.alias, p.tool);
    for (const prefix of spec.resourcePrefixes) code.add('prefix({});', prefix);
    if (fps) for (const [p, fp] of fps) code.add('bound_fp({}, {}, {});', p.alias, p.tool, fp);
    code.add('check if time($t), $t < {};', expires);
    if (spec.session !== undefined) code.add('check if session({});', spec.session);
    if (fps) code.add('check if current_fp($a, $tool, $f), bound_fp($a, $tool, $f);');

    const builder = new biscuit.BiscuitBuilder();
    builder.addCodeWithParameters(code.text, code.values, {});
    return wrap(builder.build(rootKey));
  }

  function narrow(token: Invitation, spec: NarrowSpec): Invitation {
    const hasField =
      spec.tools !== undefined ||
      spec.resourcePrefixes !== undefined ||
      spec.expiresAt !== undefined ||
      spec.fingerprints !== undefined ||
      spec.session !== undefined ||
      spec.delegatedTo !== undefined;
    if (!hasField) throw new InvitationError('spec_empty');
    const pairs = spec.tools === undefined ? undefined : checkTools(spec.tools);
    if (spec.resourcePrefixes !== undefined) checkPrefixes(spec.resourcePrefixes);
    const expires = spec.expiresAt === undefined ? undefined : checkExpiry(spec.expiresAt, nowFn());
    const fps = spec.fingerprints === undefined ? undefined : checkFingerprints(spec.fingerprints);
    if (spec.session !== undefined) checkSession(spec.session);
    if (spec.delegatedTo !== undefined && !LABEL_RE.test(spec.delegatedTo)) {
      throw new InvitationError('spec_empty', 'delegatedTo label is invalid');
    }

    const code = new Code();
    if (pairs) {
      for (const p of pairs) code.add('allow_tool({}, {});', p.alias, p.tool);
      code.add('check if server($a), tool($t), allow_tool($a, $t);');
    }
    if (spec.resourcePrefixes !== undefined) {
      for (const prefix of spec.resourcePrefixes) code.add('allow_prefix({});', prefix);
      code.add('check if resource($r), allow_prefix($p), $r.starts_with($p);');
    }
    if (fps) {
      for (const [p, fp] of fps) code.add('allow_fp({}, {}, {});', p.alias, p.tool, fp);
      code.add('check if current_fp($a, $t, $f), allow_fp($a, $t, $f);');
    }
    if (expires !== undefined) code.add('check if time($t), $t < {};', expires);
    if (spec.session !== undefined) code.add('check if session({});', spec.session);
    if (spec.delegatedTo !== undefined) code.add('delegated_to({});', spec.delegatedTo);

    const block = new biscuit.BlockBuilder();
    block.addCodeWithParameters(code.text, code.values, {});
    return wrap(token.raw.appendBlock(block));
  }

  function authorize(token: Invitation, request: AuthzRequest): AuthorizeResult {
    const blocks = token.blocks;
    const deny = (reason: AuthorizeReason, detail?: string): AuthorizeResult => ({
      verdict: 'DENY',
      reason,
      blocks,
      ...(detail === undefined ? {} : { detail }),
    });
    try {
      const { server, tool, resource, fingerprint, session, now } = request;
      const strings = [server, tool, resource, fingerprint, session];
      if (strings.some((v) => v !== undefined && typeof v !== 'string')) return deny('request_invalid', 'type');
      if (!SERVER_RE.test(server)) return deny('request_invalid', 'server');
      if (!TOOL_RE.test(tool)) return deny('request_invalid', 'tool');
      if (fingerprint !== undefined && !FINGERPRINT_RE.test(fingerprint)) return deny('request_invalid', 'fingerprint');
      if (session !== undefined && !SESSION_RE.test(session)) return deny('request_invalid', 'session');
      if (resource.startsWith('ed25519/')) return deny('request_invalid', 'resource');
      const nowMs = now instanceof Date ? now.getTime() : Number.NaN;
      if (!Number.isFinite(nowMs)) return deny('request_invalid', 'now');

      const norm = normalizeResource(resource);
      if (!norm.ok) return deny('resource_invalid', norm.reason);

      const code = new Code();
      code.add('server({}); tool({}); resource({}); time({});', server, tool, norm.path, Math.floor(nowMs / 1000));
      if (session !== undefined) code.add('session({});', session);
      if (fingerprint !== undefined) code.add('current_fp({}, {}, {});', server, tool, fingerprint);
      code.add(
        'allow if right($a, $t), server($a), tool($t), prefix($p), resource($r), $r.starts_with($p);',
      );
      code.add('deny if true;');

      const builder = new biscuit.AuthorizerBuilder();
      builder.addCodeWithParameters(code.text, code.values, {});
      const matchedPolicy = builder.buildAuthenticated(token.raw).authorizeWithLimits(limits);
      return { verdict: 'ALLOW', reason: 'ok', matchedPolicy, blocks };
    } catch (error: unknown) {
      return deny(isLogicFailure(error) ? 'logic' : 'error', describeError(error));
    }
  }

  function serialize(token: Invitation): string {
    return token.raw.toBase64();
  }

  function parse(text: string, rootPublicKey: PublicKey): Invitation {
    try {
      return wrap(biscuit.Biscuit.fromBase64(text, rootPublicKey));
    } catch {
      throw new InvitationError('token_invalid');
    }
  }

  return { invite, narrow, authorize, serialize, parse, biscuit };
}
