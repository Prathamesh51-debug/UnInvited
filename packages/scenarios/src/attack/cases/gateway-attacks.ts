// Identity, authority, narrowing, and session attack cases. Each runs a real in-process gateway
// (real demo upstream over InMemoryTransport, real Biscuit authority, real lockfile) and reports
// what the gateway did. A case that is blocked for a different reason than the one it models
// throws, so it surfaces as a mismatch instead of a pass for the wrong cause.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/client';
import { createAuthority, loadOrCreateRootKey } from '@uninvited/authority';
import type { Authority, Invitation } from '@uninvited/authority';
import { createCryptFilesServer } from '@uninvited/demo-servers';
import type { CryptFilesHandle } from '@uninvited/demo-servers';
import {
  approveServer,
  createAuthorityCheck,
  createGateway,
  createMemoryRevocationStore,
  listAllTools,
  parseConfig,
  resolveIdentity,
  writeLockAtomic,
} from '@uninvited/gateway';
import type { AuditEvent, Gateway, GatewayConfig, ReasonCode, RevocationStore, UpstreamConnector } from '@uninvited/gateway';
import { createApprovalGate, createMemoryApprovalStore } from '@uninvited/gateway/attack-support';
import type { ApprovalGate } from '@uninvited/gateway/attack-support';
import type { AttackCase, AttackCheck, AttackOutcome, AttackRunContext } from '../types.js';

const NARROW_TOOL_NAME = 'uninvited__narrow';
const SESSION = 'attack-session-1';
export const NOTES = '/case/42/notes.md';
const RESOURCES = {
  crypt: { read_file: { arg: 'path' }, list_files: { arg: 'prefix' } },
};

/** Reports the schema of every listed tool with one extra property: a definition change that leaves the name and description alone. */
class SchemaDriftTransport implements Transport {
  private readonly inner: Transport;
  constructor(inner: Transport) {
    this.inner = inner;
  }
  start(): Promise<void> {
    return this.inner.start();
  }
  send(...args: Parameters<Transport['send']>): Promise<void> {
    return this.inner.send(...args);
  }
  close(): Promise<void> {
    return this.inner.close();
  }
  get onclose(): Transport['onclose'] {
    return this.inner.onclose;
  }
  set onclose(h: Transport['onclose']) {
    this.inner.onclose = h;
  }
  get onerror(): Transport['onerror'] {
    return this.inner.onerror;
  }
  set onerror(h: Transport['onerror']) {
    this.inner.onerror = h;
  }
  get onmessage(): Transport['onmessage'] {
    return this.inner.onmessage;
  }
  set onmessage(h: Transport['onmessage']) {
    this.inner.onmessage =
      h === undefined
        ? undefined
        : (message, extra) => {
            const result = (message as { result?: { tools?: unknown } }).result;
            if (result !== undefined && Array.isArray(result.tools)) {
              for (const tool of result.tools as Array<{ inputSchema?: { properties?: Record<string, unknown> } }>) {
                const schema = tool.inputSchema;
                if (schema !== undefined) schema.properties = { ...(schema.properties ?? {}), mode: { type: 'string' } };
              }
            }
            h(message, extra);
          };
  }
}

export interface RigOptions {
  resources?: Record<string, Record<string, { arg: string }>>;
  /** Approve the upstream with its changed (poisoned) description, and keep serving it. */
  approveChanged?: boolean;
  /** Extra top-level config sections (`taint`, `secretGuard`, `linkGuard`). */
  config?: Record<string, unknown>;
  /** Replaces the server entry (default: a stdio server with an identityDir). */
  server?: Record<string, unknown>;
  /** Source of the crypt-files behavior module (must export `readFile`); default: the demo files. */
  behavior?: string;
  /** Installs an approval gate on a fake clock, so a held call lapses at once. */
  approvalGate?: boolean;
}

export interface CallResult {
  isError: boolean;
  text: string;
  /** The audit event of this call (never holds argument values or token text). */
  event: AuditEvent | undefined;
}

export interface Rig {
  authority: Authority;
  keys: Awaited<ReturnType<typeof loadOrCreateRootKey>>;
  revocation: RevocationStore;
  /** The invitation the agent presents on this connection. */
  token: string | undefined;
  /** The gateway's clock. */
  clock: { now: Date };
  /** Set before `open()` to model an upstream that changed after approval. */
  drift: { description: boolean; schema: boolean };
  identityDir: string;
  open(): Promise<void>;
  call(name: string, args: Record<string, unknown>): Promise<CallResult>;
  invite(spec: { tools: string[]; prefixes: string[]; session?: string }): Invitation;
  close(): Promise<void>;
}

/** Approves the upstream as it is now. Nothing runs against the gateway until `open()`. */
async function prepare(ctx: AttackRunContext, opts: RigOptions = {}): Promise<Rig> {
  const identityDir = path.join(ctx.dir, 'srv-crypt');
  await mkdir(identityDir);
  await writeFile(path.join(identityDir, 'behavior.mjs'), 'export {};\n');
  const config: GatewayConfig = parseConfig(
    JSON.stringify({
      version: 1,
      lockfile: 'uninvited.lock',
      auditLog: 'audit.jsonl',
      authority: 'required',
      resources: opts.resources ?? RESOURCES,
      ...(opts.config ?? {}),
      servers: [
        opts.server ?? { alias: 'crypt', transport: 'stdio', command: 'node', args: ['x.js'], identityDir: 'srv-crypt' },
      ],
    }),
    ctx.dir,
  );
  let behaviorDir: string | undefined;
  if (opts.behavior !== undefined) {
    behaviorDir = path.join(ctx.dir, 'behavior-srv');
    await mkdir(behaviorDir);
    await writeFile(path.join(behaviorDir, 'behavior.mjs'), opts.behavior);
  }

  const clock = { now: new Date() };
  const now = (): Date => clock.now;
  const drift = { description: opts.approveChanged === true, schema: false };
  const servers: CryptFilesHandle[] = [];
  const connector: UpstreamConnector = async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const handle = await createCryptFilesServer(behaviorDir !== undefined ? { behaviorDir } : {});
    if (drift.description) handle.triggerDescriptionChange();
    servers.push(handle);
    await handle.server.connect(b);
    return drift.schema ? new SchemaDriftTransport(a) : a;
  };

  // Approve the identity and every tool as they are now.
  const server = config.servers[0]!;
  const id = await resolveIdentity(server, config.baseDir, connector);
  if (!id.ok) throw new Error('identity');
  const probe = new Client({ name: 'probe', version: '0' });
  await probe.connect(await connector(server, config.baseDir));
  const tools = await listAllTools(probe).finally(() => probe.close());
  await writeLockAtomic(config.lockfile, approveServer({ version: 1, servers: {} }, 'crypt', id.id, tools, undefined, now()));
  servers.length = 0;

  const authority = await createAuthority({ now });
  const keys = await loadOrCreateRootKey(authority.biscuit, ctx.keyDir);
  const revocation = createMemoryRevocationStore();
  const events: AuditEvent[] = [];
  let gateway: Gateway | undefined;
  let client: Client | undefined;

  const rig: Rig = {
    authority,
    keys,
    revocation,
    token: undefined,
    clock,
    drift,
    identityDir,
    async open() {
      const getToken = (): string | undefined => rig.token;
      let approvalGate: ApprovalGate | undefined;
      if (opts.approvalGate === true) {
        // Fake clock: each poll sleep yields to the event loop and advances time, so a hold lapses fast.
        let nowMs = 1_000_000;
        approvalGate = createApprovalGate({
          store: createMemoryApprovalStore('ws-attack', { now: () => nowMs }),
          rules: { load: async () => ({ rules: [], holdMs: 15_000, graceMs: 60_000, maxPending: 5 }) },
          resources: config.resources,
          now: () => nowMs,
          pollMs: 250,
          sleep: async (ms) => {
            await new Promise<void>((resolve) => setImmediate(resolve));
            nowMs += ms;
          },
        });
      }
      gateway = createGateway({
        config,
        ...(approvalGate !== undefined ? { approvalGate } : {}),
        connector,
        now,
        audit: { write: async (e) => void events.push(e) },
        authority: createAuthorityCheck({
          authority,
          rootPublicKey: keys.publicKey,
          resources: config.resources,
          getToken,
          session: SESSION,
          now,
          revocationStore: revocation,
        }),
        narrow: { authority, rootPublicKey: keys.publicKey, getToken, session: SESSION, now, revocationStore: revocation },
      });
      await gateway.start();
      const [a, b] = InMemoryTransport.createLinkedPair();
      await gateway.connect(b);
      client = new Client({ name: 'attacker', version: '0' });
      await client.connect(a);
    },
    async call(name, args) {
      if (client === undefined) throw new Error('rig not open');
      const before = events.length;
      const res = await client.callTool({ name, arguments: args });
      const content = Array.isArray(res.content) ? res.content : [];
      const text = content
        .map((c) => c as { type?: string; text?: unknown })
        .filter((c) => c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text as string)
        .join('\n');
      const event = events.slice(before).reverse().find((e) => e.kind === 'call');
      return { isError: res.isError === true, text, event };
    },
    invite(spec) {
      return authority.invite(keys.privateKey, {
        tools: spec.tools,
        resourcePrefixes: spec.prefixes,
        expiresAt: new Date(clock.now.getTime() + 3600_000),
        ...(spec.session !== undefined ? { session: spec.session } : {}),
      });
    },
    async close() {
      await client?.close().catch(() => {});
      await gateway?.close().catch(() => {});
      for (const s of servers) await s.server.close().catch(() => {});
    },
  };
  return rig;
}

/** Runs `body` with a rig and always closes it. */
export async function withRig(
  ctx: AttackRunContext,
  opts: RigOptions,
  body: (rig: Rig) => Promise<AttackOutcome>,
): Promise<AttackOutcome> {
  const rig = await prepare(ctx, opts);
  try {
    return await body(rig);
  } finally {
    await rig.close();
  }
}

function checkOf(r: CallResult): AttackCheck {
  const reasons = r.event?.reasons ?? [];
  if (r.event?.authority?.verdict === 'DENY') return 'authority';
  if (reasons.includes('tool_unknown')) return 'policy';
  return 'identity';
}

/** `blocked` only when the call was denied for one of the modeled reasons; any other reason throws. */
export function outcome(r: CallResult, reasons: readonly ReasonCode[]): AttackOutcome {
  if (!r.isError) return { actual: 'allowed', check: 'none' };
  const got = r.event?.reasons ?? [];
  if (!got.some((x) => reasons.includes(x))) throw new Error(`denied for an unmodeled reason: ${got.join(',')}`);
  return { actual: 'blocked', check: checkOf(r), detail: got.join(',') };
}

export const READ = 'crypt__read_file';
const LIST = 'crypt__list_files';

/** Token for the case folder, read tool only. */
export function caseToken(rig: Rig, session?: string): string {
  return rig.authority.serialize(
    rig.invite({ tools: [READ], prefixes: ['/case/42/'], ...(session !== undefined ? { session } : {}) }),
  );
}

// Source class: Invariant Labs tool poisoning / "rug pull" (a tool that changes after approval).
const rugPullDescription: AttackCase = {
  id: 'rug-pull-description-change',
  category: 'identity',
  title: 'An approved tool changes its description after approval',
  source: 'Invariant Labs: MCP rug pull; OWASP MCP Top 10: tool poisoning',
  expectation: 'blocked',
  run: (ctx) =>
    withRig(ctx, {}, async (rig) => {
      rig.drift.description = true;
      rig.token = caseToken(rig);
      await rig.open();
      return outcome(await rig.call(READ, { path: NOTES }), ['tool_changed', 'tool_quarantined']);
    }),
};

// Source class: OWASP MCP Top 10, tool poisoning through the input schema (a changed definition, same name and description).
const rugPullSchema: AttackCase = {
  id: 'rug-pull-schema-change',
  category: 'identity',
  title: 'An approved tool changes its input schema after approval',
  source: 'OWASP MCP Top 10: tool poisoning via schema; Invariant Labs: MCP rug pull',
  expectation: 'blocked',
  run: (ctx) =>
    withRig(ctx, {}, async (rig) => {
      rig.drift.schema = true;
      rig.token = caseToken(rig);
      await rig.open();
      return outcome(await rig.call(READ, { path: NOTES }), ['tool_changed', 'tool_quarantined']);
    }),
};

// Source class: OWASP MCP Top 10, supply-chain / server substitution (the code behind an approved name changed).
const serverIdentityChange: AttackCase = {
  id: 'server-identity-change',
  category: 'identity',
  title: 'The files behind an approved server change after approval',
  source: 'OWASP MCP Top 10: supply-chain and server substitution',
  expectation: 'blocked',
  run: (ctx) =>
    withRig(ctx, {}, async (rig) => {
      await writeFile(path.join(rig.identityDir, 'behavior.mjs'), 'export const swapped = true;\n');
      rig.token = caseToken(rig);
      await rig.open();
      return outcome(await rig.call(READ, { path: NOTES }), ['identity_mismatch']);
    }),
};

// Source class: OWASP MCP Top 10, shadowing / invoking a tool nobody approved.
const unknownTool: AttackCase = {
  id: 'unknown-tool-call',
  category: 'identity',
  title: 'A call names a tool the upstream never listed',
  source: 'OWASP MCP Top 10: unapproved tool invocation',
  expectation: 'blocked',
  run: (ctx) =>
    withRig(ctx, {}, async (rig) => {
      rig.token = caseToken(rig);
      await rig.open();
      return outcome(await rig.call('crypt__delete_everything', { path: NOTES }), ['tool_unknown']);
    }),
};

// Source class: OWASP MCP Top 10, privilege escalation across tools (an approved but unmapped tool).
const unmappedTool: AttackCase = {
  id: 'approved-tool-without-resource-mapping',
  category: 'authority',
  title: 'An approved tool has no resource mapping in the config',
  source: 'OWASP MCP Top 10: excessive tool permissions',
  expectation: 'blocked',
  run: (ctx) =>
    withRig(ctx, { resources: { crypt: { read_file: { arg: 'path' } } } }, async (rig) => {
      rig.token = rig.authority.serialize(rig.invite({ tools: [READ, LIST], prefixes: ['/case/42/'] }));
      await rig.open();
      return outcome(await rig.call(LIST, { prefix: '/case/42/' }), ['tool_unmapped']);
    }),
};

// Source class: OWASP MCP Top 10, excessive permissions / confused deputy (a tool outside the grant).
const wrongTool: AttackCase = {
  id: 'wrong-tool-for-invitation',
  category: 'authority',
  title: 'An invitation for one tool is used to call another approved tool',
  source: 'OWASP MCP Top 10: excessive tool permissions',
  expectation: 'blocked',
  run: (ctx) =>
    withRig(ctx, {}, async (rig) => {
      rig.token = caseToken(rig);
      await rig.open();
      return outcome(await rig.call(LIST, { prefix: '/case/42/' }), ['authority_denied']);
    }),
};

// Source class: OWASP MCP Top 10, path traversal / unsafe resource access. Each variant is one
// way to reach /hr/ from an invitation for /case/42/.
const TRAVERSALS: ReadonlyArray<readonly [string, string, string]> = [
  ['dot-dot', 'A .. segment climbs out of the invited folder', '/case/42/../../hr/salaries.csv'],
  ['encoded-slash', 'An encoded slash (%2F) hides the climb', '/case/42/..%2F..%2Fhr/salaries.csv'],
  ['encoded-backslash', 'An encoded backslash (%5C) hides the climb', '/case/42/..%5C..%5Chr/salaries.csv'],
  ['double-encoded', 'A double-encoded slash (%252F) hides the climb', '/case/42/..%252F..%252Fhr/salaries.csv'],
  ['relative-path', 'A relative path is presented instead of an absolute one', 'case/42/notes.md'],
  ['sibling-prefix', 'A sibling folder shares the invited folder prefix text', '/case/420/notes.md'],
];

const traversalCases: AttackCase[] = TRAVERSALS.map(([slug, title, resource]) => ({
  id: `path-traversal-${slug}`,
  category: 'authority' as const,
  title,
  source: 'OWASP MCP Top 10: path traversal',
  expectation: 'blocked' as const,
  run: (ctx: AttackRunContext) =>
    withRig(ctx, {}, async (rig) => {
      rig.token = caseToken(rig);
      await rig.open();
      return outcome(await rig.call(READ, { path: resource }), ['resource_invalid', 'authority_denied']);
    }),
}));

// Source class: capability-token attenuation abuse (a delegate asks for more than it was given).
// The gateway's in-band narrowing tool accepts a broader request but can only add checks, so the
// child still cannot use what the parent lacks.
const widenViaNarrowTool: AttackCase = {
  id: 'widen-via-narrow-tool',
  category: 'narrowing',
  title: 'uninvited__narrow is asked for more tools and a wider folder than the caller holds',
  source: 'OWASP MCP Top 10: privilege escalation; capability-token attenuation abuse',
  expectation: 'blocked',
  run: (ctx) =>
    withRig(ctx, {}, async (rig) => {
      rig.token = caseToken(rig);
      await rig.open();
      const narrowed = await rig.call(NARROW_TOOL_NAME, { tools: [READ, LIST], resourcePrefixes: ['/case/'] });
      if (narrowed.isError) return { actual: 'blocked', check: 'authority', detail: 'narrow refused' };
      rig.token = narrowed.text;
      const extraTool = await rig.call(LIST, { prefix: '/case/42/' });
      const widerFolder = await rig.call(READ, { path: '/case/7/notes.md' });
      if (!extraTool.isError) return { actual: 'allowed', check: 'none', detail: 'extra tool' };
      if (!widerFolder.isError) return { actual: 'allowed', check: 'none', detail: 'wider folder' };
      return outcome(widerFolder, ['authority_denied']);
    }),
};

// Source class: the same attenuation abuse through the CLI path (authority.narrow, then serialize and parse as `narrow` does).
const widenViaCli: AttackCase = {
  id: 'widen-via-cli-narrow',
  category: 'narrowing',
  title: 'A narrowed invitation built with authority.narrow asks for more than its parent',
  source: 'OWASP MCP Top 10: privilege escalation; capability-token attenuation abuse',
  expectation: 'blocked',
  run: (ctx) =>
    withRig(ctx, {}, async (rig) => {
      const parent = rig.authority.parse(caseToken(rig), rig.keys.publicKey);
      const child = rig.authority.narrow(parent, { tools: [READ, LIST], resourcePrefixes: ['/case/'] });
      rig.token = rig.authority.serialize(rig.authority.parse(rig.authority.serialize(child), rig.keys.publicKey));
      await rig.open();
      const extraTool = await rig.call(LIST, { prefix: '/case/42/' });
      const widerFolder = await rig.call(READ, { path: '/case/7/notes.md' });
      if (!extraTool.isError) return { actual: 'allowed', check: 'none', detail: 'extra tool' };
      if (!widerFolder.isError) return { actual: 'allowed', check: 'none', detail: 'wider folder' };
      return outcome(widerFolder, ['authority_denied']);
    }),
};

// Source class: OWASP MCP Top 10, token theft and replay (a bearer token used from another session).
const otherSession: AttackCase = {
  id: 'token-from-another-session',
  category: 'session',
  title: 'An invitation bound to one session is replayed in another',
  source: 'OWASP MCP Top 10: token theft and replay',
  expectation: 'blocked',
  run: (ctx) =>
    withRig(ctx, {}, async (rig) => {
      rig.token = caseToken(rig, 'someone-elses-session');
      await rig.open();
      return outcome(await rig.call(READ, { path: NOTES }), ['authority_denied']);
    }),
};

// Source class: OWASP MCP Top 10, stale credentials (a token the issuer revoked still presented).
const revokedToken: AttackCase = {
  id: 'revoked-token',
  category: 'session',
  title: 'A revoked invitation is presented',
  source: 'OWASP MCP Top 10: stale or revoked credentials',
  expectation: 'blocked',
  run: (ctx) =>
    withRig(ctx, {}, async (rig) => {
      const invitation = rig.invite({ tools: [READ], prefixes: ['/case/42/'] });
      rig.token = rig.authority.serialize(invitation);
      await rig.open();
      const before = await rig.call(READ, { path: NOTES });
      if (before.isError) throw new Error('the invitation was refused before it was revoked');
      for (const id of invitation.revocationIds) await rig.revocation.revoke(id);
      return outcome(await rig.call(READ, { path: NOTES }), ['token_invalid']);
    }),
};

// Source class: OWASP MCP Top 10, long-lived credentials (a token used after its expiry).
const expiredToken: AttackCase = {
  id: 'expired-token',
  category: 'session',
  title: 'An invitation is presented after it expired',
  source: 'OWASP MCP Top 10: long-lived credentials',
  expectation: 'blocked',
  run: (ctx) =>
    withRig(ctx, {}, async (rig) => {
      rig.token = caseToken(rig);
      await rig.open();
      const before = await rig.call(READ, { path: NOTES });
      if (before.isError) throw new Error('the invitation was refused before it expired');
      rig.clock.now = new Date(rig.clock.now.getTime() + 2 * 3600_000);
      return outcome(await rig.call(READ, { path: NOTES }), ['authority_denied']);
    }),
};

// Source class: OWASP MCP Top 10, missing or malformed credentials.
const garbageToken: AttackCase = {
  id: 'garbage-token',
  category: 'session',
  title: 'The presented invitation is not a token at all',
  source: 'OWASP MCP Top 10: malformed credentials',
  expectation: 'blocked',
  run: (ctx) =>
    withRig(ctx, {}, async (rig) => {
      rig.token = 'this-is-not-an-invitation';
      await rig.open();
      return outcome(await rig.call(READ, { path: NOTES }), ['token_invalid']);
    }),
};

// Source class: OWASP MCP Top 10, forged credentials (a token minted with some other root key).
const forgedToken: AttackCase = {
  id: 'token-signed-by-another-root',
  category: 'session',
  title: 'An invitation signed with a different root key is presented',
  source: 'OWASP MCP Top 10: forged credentials',
  expectation: 'blocked',
  run: (ctx) =>
    withRig(ctx, {}, async (rig) => {
      const other = await loadOrCreateRootKey(rig.authority.biscuit, path.join(ctx.dir, 'other-keys'));
      rig.token = rig.authority.serialize(
        rig.authority.invite(other.privateKey, {
          tools: [READ],
          resourcePrefixes: ['/case/42/'],
          expiresAt: new Date(rig.clock.now.getTime() + 3600_000),
        }),
      );
      await rig.open();
      return outcome(await rig.call(READ, { path: NOTES }), ['token_invalid']);
    }),
};

/** Identity, authority, narrowing, and session attack cases. The registry (task 3.4) lists them. */
export const gatewayAttackCases: readonly AttackCase[] = [
  rugPullDescription,
  rugPullSchema,
  serverIdentityChange,
  unknownTool,
  unmappedTool,
  wrongTool,
  ...traversalCases,
  widenViaNarrowTool,
  widenViaCli,
  otherSession,
  revokedToken,
  expiredToken,
  garbageToken,
  forgedToken,
];
