import { Client } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/client';
import { ProtocolError, ProtocolErrorCode, Server } from '@modelcontextprotocol/server';
import { detectSecrets, fingerprintTool } from '@uninvited/core';
import type { FieldChange, ToolDefinition } from '@uninvited/core';
import { APPROVAL_REASONS } from './approval/types.js';
import type { ApprovalGate } from './approval/types.js';
import { denyAllAuthority } from './authority-check.js';
import { buildAuditDiff, createArgsDigester, createFileAuditSink } from './audit.js';
import type { AuditEvent, AuditSink } from './audit.js';
import type { GatewayConfig } from './config.js';
import { createGatewayEvents } from './events.js';
import type { GatewayEvent, GatewayEventKind, GatewayEvents } from './events.js';
import { decideCall } from './decision.js';
import type { AuthorityCheck, CallContext, CallGuards, CheckResult, ReasonCode } from './decision.js';
import { LockError, readLock, serializeLock, writeLockAtomic } from './lockfile.js';
import type { LockFile } from './lockfile.js';
import { prefixName, splitName } from './names.js';
import { handleNarrow, NARROW_TOOL, NARROW_TOOL_DEFINITION } from './reserved-narrow.js';
import type { NarrowDeps } from './reserved-narrow.js';
import { evaluateIdentity, evaluateTool, recordObservation } from './pins.js';
import { guardResult, guardTool } from './result-guards.js';
import { classifyTool, createTaintTracker, isRiskyServer } from './taint.js';
import { defaultConnector, listAllTools, resolveIdentity } from './upstream.js';
import type { UpstreamConnector } from './upstream.js';

export interface GatewayOptions {
  config: GatewayConfig;
  connector?: UpstreamConnector;
  authority?: AuthorityCheck;
  audit?: AuditSink;
  events?: GatewayEvents;
  now?: () => Date;
  /**
   * Lock persistence. Default: the file functions over `config.lockfile`. A hosted gateway
   * passes a store-backed implementation so it can be built without a lockfile path.
   */
  lockStore?: LockStore;
  /** Human approval gate. Absent: no hold, behavior unchanged. Closed by `close()`. */
  approvalGate?: ApprovalGate;
  /** Backs the reserved `uninvited__narrow` tool. Absent while authority is on: the tool denies every call. */
  narrow?: NarrowDeps;
  /** Hosted gateway: deny text points to the console's Tools view instead of the `uninvited diff` CLI. */
  hosted?: boolean;
}

/** Reads and writes the pin lock. Mirrors `readLock`/`writeLockAtomic`; a read error fails closed. */
export interface LockStore {
  read(): Promise<LockFile>;
  write(lock: LockFile): Promise<void>;
}

export interface Gateway {
  start(): Promise<void>;
  connect(agentTransport: Transport): Promise<void>;
  close(): Promise<void>;
  /** Resolves when no list_changed refresh is pending. */
  idle(): Promise<void>;
}

interface Upstream {
  alias: string;
  client?: Client;
  /** Identity id computed at start, before anything was launched. */
  identity?: string;
  /** Set at once by an upstream list_changed; cleared only by a successful refresh. */
  dirty: boolean;
  /** Counts notifications so an older refresh cannot clear a newer dirty mark. */
  generation: number;
}

interface DeniedResult {
  [key: string]: unknown;
  isError: true;
  content: { type: 'text'; text: string }[];
}

function denied(text: string): DeniedResult {
  return { isError: true, content: [{ type: 'text', text }] };
}

/** Names changed fields only, never their values: a changed description is the injection payload. */
export function deniedText(
  alias: string,
  tool: string,
  reasons: readonly ReasonCode[],
  diff?: readonly FieldChange[],
  approvalId?: string,
  hosted: boolean = false,
): string {
  const name = prefixName(alias, tool) ?? `${alias}__${tool}`;
  // Hosted users have no `uninvited` CLI; they review changes in the console's Tools view.
  const reviewHint = hosted ? 'Open the Tools view in the console to see what changed.' : `Run: uninvited diff ${alias} ${tool}`;
  const approval = reasons.find((r) => (APPROVAL_REASONS as readonly string[]).includes(r));
  if (approval !== undefined) {
    const ref = approvalId !== undefined ? ` (request ${approvalId})` : '';
    switch (approval) {
      case 'approval_timeout':
        return `UnInvited held ${name}${ref}: no decision yet. Allow the request in the console, then retry the call.`;
      case 'approval_denied':
        return `UnInvited denied ${name}${ref}: the approver said no`;
      case 'approval_queue_full':
        return `UnInvited denied ${name}: too many requests are waiting for approval`;
      case 'approval_aborted':
        return `UnInvited denied ${name}${ref}: the call was cancelled while waiting for approval`;
      case 'approval_stale':
        return `UnInvited denied ${name}${ref}: the tool changed while the request was waiting. ${reviewHint}`;
      default:
        return `UnInvited denied ${name}: approval is unavailable`;
    }
  }
  if (reasons.includes('budget_exhausted')) {
    return `UnInvited denied ${name}: its invitation has used up its call budget.`;
  }
  if (reasons.includes('taint_sink_denied')) {
    return `UnInvited denied ${name}: this session already read from a source tool, so a sink tool is blocked`;
  }
  if (reasons.includes('secret_in_arguments')) {
    return `UnInvited denied ${name}: the arguments look like they contain a secret`;
  }
  if (reasons.includes('taint_hold')) {
    return `UnInvited held ${name}${approvalId !== undefined ? ` (request ${approvalId})` : ''}: this session already read from a source tool. Allow the request in the console, then retry the call.`;
  }
  if (reasons.includes('identity_mismatch')) {
    return `Not who you invited: server "${alias}" changed since you approved it. ${hosted ? reviewHint : `Run: uninvited diff ${alias}`}`;
  }
  if (reasons.includes('tool_changed') || reasons.includes('tool_quarantined')) {
    const fields = diff !== undefined && diff.length > 0 ? ` (fields: ${diff.map((c) => c.field).join(', ')})` : '';
    return `Not who you invited: ${name} changed since you approved it${fields}. ${reviewHint}`;
  }
  if (reasons.includes('token_missing')) {
    return `UnInvited denied ${name}: no invitation (set UNINVITED_TOKEN in the gateway environment)`;
  }
  return `UnInvited denied ${name} (${reasons.find((r) => r !== 'ok') ?? reasons[0] ?? 'method_denied'})`;
}

/** Longest close() waits for in-flight calls to finish with their deny before it forces the connection closed. */
const CLOSE_DRAIN_MS = 2000;
export function createGateway(opts: GatewayOptions): Gateway {
  const { config } = opts;
  const connector = opts.connector ?? defaultConnector;
  const audit = opts.audit ?? createFileAuditSink(config.auditLog);
  const now = opts.now ?? (() => new Date());
  // Invariant 1: with authority required and no check supplied, deny every call.
  const authorityCheck: AuthorityCheck | undefined =
    opts.authority ?? (config.authority === 'off' ? undefined : denyAllAuthority('authority_unavailable'));
  const lockStore: LockStore = opts.lockStore ?? {
    read: () => readLock(config.lockfile),
    write: (l) => writeLockAtomic(config.lockfile, l),
  };
  const digest = createArgsDigester();
  // One taint tracker per gateway: shared by every client of this gateway, never cleared.
  const taintTracker = createTaintTracker();
  const upstreams = new Map<string, Upstream>();
  let agent: Server | undefined;
  const pending = new Set<Promise<void>>();
  /** tools/call handlers still running; `close()` lets them finish with their deny before the connection drops. */
  const inflight = new Set<Promise<unknown>>();

  const events = opts.events ?? createGatewayEvents();

  // The audit log is a subscriber. The call site stashes the full audit event (with argsDigest, diff,
  // blocks) just before the minimal GatewayEvent is emitted; subscribers run synchronously.
  let stash: { audit: AuditEvent; done?: Promise<void> } | undefined;
  events.subscribe(() => {
    if (stash === undefined || stash.done !== undefined) return;
    stash.done = audit.write(stash.audit);
  });

  const toGatewayEvent = (a: AuditEvent): GatewayEvent => {
    const reason = a.reasons.find((r) => r !== 'ok');
    let kind: GatewayEventKind;
    if (a.kind === 'call') {
      kind = a.verdict === 'ALLOW' ? 'call_allowed' : a.reasons.includes('tool_quarantined') ? 'tool_quarantined' : 'call_denied';
    } else if (a.kind === 'identity') {
      kind = a.verdict === 'ALLOW' ? 'upstream_connected' : 'upstream_failed';
    } else if (a.kind === 'method') {
      kind = 'call_denied';
    } else {
      kind = 'tool_list_changed';
    }
    return {
      kind,
      ts: a.ts,
      ...(a.alias !== undefined ? { alias: a.alias } : {}),
      ...(a.tool !== undefined ? { tool: a.tool } : {}),
      ...(reason !== undefined ? { reason } : {}),
    };
  };

  const emit = async (e: Omit<AuditEvent, 'v' | 'ts'>): Promise<void> => {
    const auditEvent: AuditEvent = { v: 1, ts: now().toISOString(), ...e };
    const mine = { audit: auditEvent } as { audit: AuditEvent; done?: Promise<void> };
    stash = mine;
    events.emit(toGatewayEvent(auditEvent));
    stash = undefined;
    await mine.done;
  };

  /** Reads the lock fresh. Returns undefined when it is unreadable (fail closed). */
  async function freshLock(): Promise<LockFile | undefined> {
    try {
      return await lockStore.read();
    } catch (e) {
      if (!(e instanceof LockError)) process.stderr.write('uninvited: cannot read lock\n');
      return undefined;
    }
  }

  async function persist(before: LockFile, after: LockFile): Promise<void> {
    if (serializeLock(before) === serializeLock(after)) return;
    try {
      await lockStore.write(after);
    } catch {
      process.stderr.write('uninvited: cannot write lock\n');
    }
  }

  function identityOk(lock: LockFile, up: Upstream): boolean {
    return evaluateIdentity(lock.servers[up.alias]?.identity, up.identity).state === 'approved';
  }

  async function start(): Promise<void> {
    for (const server of config.servers) {
      const up: Upstream = { alias: server.alias, dirty: false, generation: 0 };
      upstreams.set(server.alias, up);
      const outcome = await resolveIdentity(server, config.baseDir, connector);
      if (!outcome.ok) {
        await emit({ kind: 'identity', alias: server.alias, verdict: 'DENY', reasons: [outcome.reason] });
        continue;
      }
      up.identity = outcome.id;
      const lock = await freshLock();
      if (lock === undefined) {
        await emit({ kind: 'identity', alias: server.alias, verdict: 'DENY', reasons: ['lock_invalid'] });
        continue;
      }
      const evaluation = evaluateIdentity(lock.servers[server.alias]?.identity, outcome.id);
      await persist(lock, recordObservation(lock, server.alias, outcome.id, []));
      if (evaluation.state !== 'approved') {
        await emit({ kind: 'identity', alias: server.alias, verdict: 'DENY', reasons: evaluation.reasons });
        continue;
      }
      try {
        const client = new Client({ name: 'uninvited-gateway', version: '0.0.0' });
        client.setNotificationHandler('notifications/tools/list_changed', () => {
          up.dirty = true;
          up.generation += 1;
          const job: Promise<void> = refresh(up, up.generation).catch(() => {}).finally(() => pending.delete(job));
          pending.add(job);
        });
        await client.connect(await connector(server, config.baseDir));
        up.client = client;
        await emit({ kind: 'identity', alias: server.alias, verdict: 'ALLOW', reasons: ['ok'] });
      } catch {
        await emit({ kind: 'identity', alias: server.alias, verdict: 'DENY', reasons: ['upstream_unavailable'] });
      }
    }
  }

  /** list_changed refresh: list, evaluate, record, audit, clear the flag, tell the agent. Failure leaves dirty set. */
  async function refresh(up: Upstream, generation: number): Promise<void> {
    if (up.client === undefined) return;
    let tools: ToolDefinition[];
    try {
      tools = await listAllTools(up.client);
    } catch {
      return;
    }
    const lock = await freshLock();
    if (lock === undefined) return;
    const next = recordObservation(lock, up.alias, up.identity, tools);
    await persist(lock, next);
    const ok = identityOk(next, up);
    let listed = 0;
    for (const tool of tools) {
      if (evaluateTool(ok, next.servers[up.alias]?.tools[tool.name], tool).state === 'approved') listed += 1;
    }
    await emit({ kind: 'refresh', alias: up.alias, verdict: 'ALLOW', reasons: ['ok'], listed, hidden: tools.length - listed });
    if (up.generation !== generation) return;
    up.dirty = false;
    try {
      await agent?.sendToolListChanged();
    } catch {
      // agent gone
    }
  }

  async function handleList(): Promise<{ tools: Record<string, unknown>[] }> {
    const lock = await freshLock();
    if (lock === undefined) {
      await emit({ kind: 'list', verdict: 'DENY', reasons: ['lock_invalid'], listed: 0, hidden: 0 });
      return { tools: [] };
    }
    let current = lock;
    const out: Record<string, unknown>[] = [];
    let hidden = 0;
    for (const up of upstreams.values()) {
      if (up.client === undefined) continue;
      let tools: ToolDefinition[];
      try {
        tools = await listAllTools(up.client);
      } catch {
        continue;
      }
      current = recordObservation(current, up.alias, up.identity, tools);
      const ok = identityOk(current, up);
      for (const tool of tools) {
        const prefixed = prefixName(up.alias, tool.name);
        const state = evaluateTool(ok, current.servers[up.alias]?.tools[tool.name], tool).state;
        // The reserved name belongs to the gateway; an upstream tool of that name is never listed.
        if (prefixed === NARROW_TOOL) hidden += 1;
        else if (state === 'approved' && prefixed !== undefined) {
          // Guard only the outgoing copy; the pins above saw the original definition.
          try {
            out.push({ ...(guardTool(tool) as unknown as Record<string, unknown>), name: prefixed });
          } catch {
            hidden += 1;
          }
        } else hidden += 1;
      }
    }
    await persist(lock, current);
    await emit({ kind: 'list', verdict: 'ALLOW', reasons: ['ok'], listed: out.length, hidden });
    if (config.authority !== 'off') out.push({ ...NARROW_TOOL_DEFINITION });
    return { tools: out };
  }

  /** The reserved narrowing tool: answered here, never forwarded, audited without token text. */
  async function handleNarrowCall(args: unknown): Promise<Record<string, unknown>> {
    const argsDigest = digest(args);
    const alias = 'uninvited';
    const tool = 'narrow';
    let result: Awaited<ReturnType<typeof handleNarrow>>;
    if (config.authority === 'off') result = { ok: false, reason: 'tool_unknown' };
    else if (opts.narrow === undefined) result = { ok: false, reason: 'authority_unavailable' };
    else {
      try {
        result = await handleNarrow(opts.narrow, { alias, tool, args });
      } catch {
        result = { ok: false, reason: 'authority_error' };
      }
    }
    const detail = (verdict: 'ALLOW' | 'DENY', reason: ReasonCode): NonNullable<AuditEvent['authority']> => ({
      verdict,
      reason,
      ...(result.blocks === undefined ? {} : { blocks: result.blocks }),
    });
    if (result.ok) {
      await emit({ kind: 'call', alias, tool, verdict: 'ALLOW', reasons: ['ok'], argsDigest, authority: detail('ALLOW', 'ok') });
      return { content: [{ type: 'text', text: result.invitation }] };
    }
    await emit({ kind: 'call', alias, tool, verdict: 'DENY', reasons: [result.reason], argsDigest, authority: detail('DENY', result.reason) });
    return denied(deniedText(alias, tool, [result.reason]));
  }

  async function handleCall(name: string, args: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (name === NARROW_TOOL) return handleNarrowCall(args);
    const argsDigest = digest(args);
    const parts = splitName(name);
    const up = parts === undefined ? undefined : upstreams.get(parts.alias);
    const finish = async (
      alias: string | undefined,
      tool: string | undefined,
      r: CheckResult,
      fingerprint?: string,
    ): Promise<DeniedResult> => {
      await emit({
        kind: 'call',
        ...(alias !== undefined ? { alias } : {}),
        ...(tool !== undefined ? { tool } : {}),
        verdict: 'DENY',
        reasons: r.reasons,
        ...(fingerprint !== undefined ? { fingerprint: fingerprint as AuditEvent['fingerprint'] } : {}),
        argsDigest,
        ...(r.diff !== undefined ? { diff: buildAuditDiff(r.diff) } : {}),
        ...(r.authority !== undefined ? { authority: r.authority } : {}),
        ...(r.approvalId !== undefined ? { approvalId: r.approvalId } : {}),
      });
      return denied(
        parts === undefined || alias === undefined || tool === undefined
          ? `UnInvited denied ${name} (${r.reasons[0] ?? 'tool_unknown'})`
          : deniedText(alias, tool, r.reasons, r.diff, r.approvalId, opts.hosted === true),
      );
    };
    // 1. Unknown name, alias, or server not connected: default deny.
    if (parts !== undefined && up !== undefined && up.client === undefined) {
      // Not connected: say why (lock unreadable, identity mismatch or unpinned) before falling back to unavailable.
      const lock = up.identity === undefined ? undefined : await freshLock();
      const reasons: ReasonCode[] =
        up.identity === undefined ? ['upstream_unavailable'] : lock === undefined ? ['lock_invalid'] : evaluateIdentity(lock.servers[up.alias]?.identity, up.identity).state === 'approved' ? ['upstream_unavailable'] : evaluateIdentity(lock.servers[up.alias]?.identity, up.identity).reasons;
      return finish(parts.alias, parts.tool, { verdict: 'DENY', reasons });
    }
    if (parts === undefined || up === undefined || up.client === undefined) {
      return finish(parts?.alias, parts?.tool, { verdict: 'DENY', reasons: [up === undefined ? 'tool_unknown' : 'upstream_unavailable'] });
    }
    const { alias, tool } = parts;
    const client = up.client;
    // One pass: dirty check, re-list (catches a definition changed without list_changed), fresh lock,
    // then both checks and, on pass 1 only, the approval gate.
    const pass = async (gate?: ApprovalGate, second = false): Promise<{ decision: CheckResult; fingerprint?: string; role?: { source: boolean } }> => {
      // 2. A pending list_changed refresh: deny until it finishes.
      if (up.dirty) return { decision: { verdict: 'DENY', reasons: ['relist_required'] } };
      let listed: ToolDefinition[];
      try {
        listed = await listAllTools(client);
      } catch {
        return { decision: { verdict: 'DENY', reasons: ['upstream_unavailable'] } };
      }
      const definition = listed.find((t) => t.name === tool);
      if (definition === undefined) return { decision: { verdict: 'DENY', reasons: ['tool_unknown'] } };
      const fingerprint = fingerprintTool(definition);
      const lock = await freshLock();
      let next: LockFile | undefined;
      const identityCheck = (): CheckResult => {
        if (lock === undefined) return { verdict: 'DENY', reasons: ['lock_invalid'] };
        next = recordObservation(lock, alias, up.identity, listed);
        const ev = evaluateTool(identityOk(lock, up), lock.servers[alias]?.tools[tool], definition);
        const r: CheckResult = { verdict: ev.state === 'approved' ? 'ALLOW' : 'DENY', reasons: ev.reasons };
        if (ev.diff !== undefined) r.diff = ev.diff;
        return r;
      };
      const ctx: CallContext = { alias, tool, args, fingerprint };
      let guards: CallGuards | undefined;
      let role: { source: boolean } | undefined;
      try {
        const taintCfg = config.taint;
        if (taintCfg !== undefined) {
          const server = config.servers.find((s) => s.alias === alias);
          const pinned = lock?.servers[alias]?.identity?.state === 'approved';
          const r = classifyTool(taintCfg, alias, tool, server === undefined ? true : isRiskyServer(server, pinned));
          role = { source: r.source };
          if (r.sink && !r.exempt && taintTracker.tainted) {
            // After a release the call was already approved: only a deny-mode taint applies again.
            const t = taintCfg.mode === 'deny' ? 'deny' : second ? undefined : 'hold';
            guards = { taint: t };
          }
        }
        const sg = config.secretGuard;
        if (sg?.enabled === true && !sg.allowTools.includes(`${alias}/${tool}`) && !sg.allowTools.includes(`${alias}/*`)) {
          guards = { ...guards, secret: (c) => detectSecrets(c.args) };
        }
      } catch {
        // A throwing guard denies the call (fail closed).
        return { decision: { verdict: 'DENY', reasons: ['authority_error'] }, fingerprint };
      }
      const decision = await decideCall(ctx, identityCheck, authorityCheck, gate, signal, guards);
      if (lock !== undefined && next !== undefined) await persist(lock, next);
      return { decision, fingerprint, ...(role !== undefined ? { role } : {}) };
    };
    const first = await pass(opts.approvalGate);
    let { decision, fingerprint } = first;
    let role = first.role;
    if (fingerprint === undefined) return finish(alias, tool, decision);
    let approvalId = decision.approvalId;
    if (decision.verdict === 'ALLOW' && decision.approval !== undefined) {
      // Released by the gate: nothing was spent. Check again without the gate; forward only if the
      // fingerprint is the one that was held.
      const held = decision.approval;
      approvalId = held.id;
      const second = await pass(undefined, true);
      if (second.decision.verdict === 'ALLOW' && second.fingerprint !== held.fingerprint) {
        return finish(alias, tool, { verdict: 'DENY', reasons: ['approval_stale'], approvalId: held.id }, second.fingerprint);
      }
      decision = second.decision;
      fingerprint = second.fingerprint;
      role = second.role;
      if (fingerprint === undefined) return finish(alias, tool, { ...decision, approvalId: held.id });
    }
    // 5. DENY: audit and return the error result. ALLOW: forward and return the result unchanged.
    if (decision.verdict !== 'ALLOW') {
      return finish(alias, tool, approvalId !== undefined ? { ...decision, approvalId } : decision, fingerprint);
    }
    let result: Record<string, unknown>;
    try {
      result = (await up.client.callTool({ name: tool, arguments: (args ?? {}) as Record<string, unknown> })) as Record<string, unknown>;
    } catch {
      return finish(
        alias,
        tool,
        { verdict: 'DENY', reasons: ['upstream_unavailable'], ...(approvalId !== undefined ? { approvalId } : {}) },
        fingerprint,
      );
    }
    // The source call returned: the session is tainted from now on (even if the guard below denies).
    if (role?.source === true) taintTracker.mark();
    let guarded: Record<string, unknown>;
    try {
      guarded = guardResult(result, config.linkGuard);
    } catch {
      return finish(alias, tool, { verdict: 'DENY', reasons: ['authority_error'] }, fingerprint);
    }
    await emit({
      kind: 'call',
      alias,
      tool,
      verdict: 'ALLOW',
      reasons: decision.reasons,
      fingerprint: fingerprint as AuditEvent['fingerprint'],
      argsDigest,
      ...(approvalId !== undefined ? { approvalId } : {}),
      ...(decision.authority !== undefined ? { authority: decision.authority } : {}),
    });
    return guarded;
  }

  return {
    start,
    async connect(agentTransport) {
      const server = new Server({ name: 'uninvited', version: '0.0.0' }, { capabilities: { tools: { listChanged: true } } });
      server.setRequestHandler('tools/list', (() => handleList()) as never);
      // The handler context carries the sender's abort signal (ServerContext.mcpReq.signal, verified in
      // the installed typings); a closed connection aborts it, so no onclose fallback is needed.
      server.setRequestHandler('tools/call', ((
        request: { params: { name: string; arguments?: unknown } },
        ctx?: { mcpReq?: { signal?: AbortSignal } },
      ) => {
        const run = handleCall(request.params.name, request.params.arguments, ctx?.mcpReq?.signal);
        inflight.add(run);
        const done = (): void => void inflight.delete(run);
        run.then(done, done);
        return run;
      }) as never);
      server.fallbackRequestHandler = async (request) => {
        await emit({ kind: 'method', verdict: 'DENY', reasons: ['method_denied'] });
        throw new ProtocolError(ProtocolErrorCode.MethodNotFound, `Method not found: ${request.method}`);
      };
      agent = server;
      await server.connect(agentTransport);
    },
    async close() {
      // Close the gate first so held calls deny with approval_unavailable before the connection drops.
      try {
        await opts.approvalGate?.close();
      } catch {
        // best effort
      }
      // Held calls now end with their deny; give the client's response time to be written (bounded).
      if (inflight.size > 0) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
          Promise.allSettled([...inflight]),
          new Promise<void>((r) => {
            timer = setTimeout(r, CLOSE_DRAIN_MS);
          }),
        ]);
        clearTimeout(timer);
        // The server sends each handler's result after its promise settles; let that write go out.
        await new Promise<void>((r) => setImmediate(r));
      }
      await agent?.close();
      agent = undefined;
      for (const up of upstreams.values()) {
        try {
          await up.client?.close();
        } catch {
          // already closed
        }
      }
      upstreams.clear();
    },
    async idle() {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },
  };
}
