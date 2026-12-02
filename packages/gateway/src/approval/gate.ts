// Approval gate (spec human-approval, task 4.1). Runs after the identity and authority checks allowed
// a call: matches rules, holds the call up to holdMs, and releases it only on an Allow for its id.
// Every other ending is a deny with its own reason code. No argument value or token reaches an
// event or an audit line; the only per-call data kept is the record (names, opt-in preview).
import type { AuditSink } from '../audit.js';
import type { CallContext, ReasonCode } from '../decision.js';
import type { GatewayEvent, GatewayEvents } from '../events.js';
import { buildRecord, createRequestKeyer } from './record.js';
import type { RequestKeyer } from './record.js';
import { matchRule, resourceOf } from './rules.js';
import type {
  ApprovalGate,
  ApprovalReason,
  ApprovalSettings,
  ApprovalStore,
  GateCheckOptions,
  GateResult,
  PendingRecord,
  RulesSource,
} from './types.js';
import { APPROVAL_LIMITS } from './types.js';

export type ApprovalAuditState = 'requested' | 'released' | 'denied' | 'lapsed' | 'aborted';

export interface ApprovalGateDeps {
  store: ApprovalStore;
  rules: RulesSource;
  /** `config.resources`: how the gate finds the resource of a call. */
  resources: Record<string, Record<string, { arg: string }>>;
  events?: Pick<GatewayEvents, 'emit'>;
  /** Receives `approval` lines. A write failure never changes a decision. */
  audit?: AuditSink;
  /** Milliseconds clock. Default `Date.now`. */
  now?: () => number;
  /** Waits `ms` or until `signal` aborts. Default: an abortable timer. Tests inject a fake-clock sleep. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Interval between decision polls. Default 250. */
  pollMs?: number;
  /** Stored on each record so a file store can sweep records of a dead process. Default `process.pid`. */
  ownerPid?: number;
  /** Request-key HMAC source. Default: a fresh random key per gate. */
  keyer?: RequestKeyer;
}

interface Entry {
  rec: PendingRecord;
  settings: ApprovalSettings;
  /** Callers currently waiting on this entry. */
  waiters: number;
  /** Set synchronously by the one call that consumes the Allow (compare-and-set). */
  consumed: boolean;
  /** Set when the request ended (deny, release, close) so other waiters stop. */
  ended?: ApprovalReason | 'released';
}

const DEFAULT_POLL_MS = 250;

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted === true) return resolve();
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/**
 * Creates the gate. `check` returns `none` (no rule matched), `release` (one Allow consumed; the
 * caller must run both checks again), or `deny` with a reason. Any store or rules failure denies.
 */
export function createApprovalGate(deps: ApprovalGateDeps): ApprovalGate {
  const { store, rules, resources } = deps;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  const pollMs = deps.pollMs !== undefined && deps.pollMs > 0 ? deps.pollMs : DEFAULT_POLL_MS;
  const ownerPid = deps.ownerPid ?? process.pid;
  const keyer = deps.keyer ?? createRequestKeyer();
  const byKey = new Map<string, Entry>();
  const closing = new AbortController();
  let closed = false;

  const emit = (kind: GatewayEvent['kind'], ctx: CallContext, reason?: ReasonCode): void => {
    try {
      deps.events?.emit({
        kind,
        ts: new Date(now()).toISOString(),
        alias: ctx.alias,
        tool: ctx.tool,
        ...(reason !== undefined ? { reason } : {}),
      });
    } catch {
      // a failing subscriber never changes a decision
    }
  };

  const record = async (
    ctx: CallContext,
    state: ApprovalAuditState,
    id: string | undefined,
    reason?: ReasonCode,
  ): Promise<void> => {
    try {
      await deps.audit?.write({
        v: 1,
        ts: new Date(now()).toISOString(),
        kind: 'approval',
        alias: ctx.alias,
        tool: ctx.tool,
        reasons: reason === undefined ? [] : [reason],
        ...(id !== undefined ? { approvalId: id } : {}),
        approvalState: state,
      });
    } catch {
      // audit failure never changes a decision
    }
  };

  const forget = async (key: string, e: Entry): Promise<void> => {
    if (byKey.get(key) === e) byKey.delete(key);
    try {
      await store.remove(e.rec.id);
    } catch {
      // the record expires on its own
    }
  };

  /** Ends a request with a deny: removes it and reports. */
  const finish = async (ctx: CallContext, key: string, e: Entry, reason: ApprovalReason): Promise<GateResult> => {
    e.ended ??= reason;
    await forget(key, e);
    emit('approval_denied', ctx, reason);
    await record(ctx, 'denied', e.rec.id, reason);
    return { kind: 'deny', reason, id: e.rec.id };
  };

  /** Keeps the record, marked lapsed, decidable until the grace limit. */
  const lapse = async (
    ctx: CallContext,
    key: string,
    e: Entry,
    reason: 'approval_timeout' | 'approval_aborted',
  ): Promise<GateResult> => {
    e.waiters = Math.max(0, e.waiters - 1);
    if (e.ended === undefined && e.waiters === 0) {
      e.rec = { ...e.rec, state: 'lapsed', graceUntilMs: now() + e.settings.graceMs };
      try {
        await store.update(e.rec);
      } catch {
        return finishUnavailable(ctx, key, e);
      }
    }
    emit('approval_denied', ctx, reason);
    await record(ctx, reason === 'approval_aborted' ? 'aborted' : 'lapsed', e.rec.id, reason);
    return { kind: 'deny', reason, id: e.rec.id };
  };

  const finishUnavailable = (ctx: CallContext, key: string, e: Entry): Promise<GateResult> =>
    finish(ctx, key, e, 'approval_unavailable');

  const refuse = async (ctx: CallContext, reason: ApprovalReason): Promise<GateResult> => {
    emit('approval_denied', ctx, reason);
    await record(ctx, 'denied', undefined, reason);
    return { kind: 'deny', reason };
  };

  /** Drops lapsed entries past their grace limit so the map stays bounded. */
  const sweep = async (): Promise<void> => {
    const t = now();
    for (const [key, e] of [...byKey]) {
      if (e.rec.state === 'lapsed' && e.waiters === 0 && e.rec.graceUntilMs < t) await forget(key, e);
    }
  };

  const release = async (ctx: CallContext, key: string, e: Entry): Promise<GateResult> => {
    // Compare-and-set: the first caller to get here keeps the grant; the code up to this point has
    // no await between the read of `consumed` and its assignment.
    if (e.consumed) {
      e.waiters = Math.max(0, e.waiters - 1);
      return { kind: 'deny', reason: 'approval_timeout', id: e.rec.id };
    }
    e.consumed = true;
    e.ended = 'released';
    await forget(key, e);
    emit('approval_allowed', ctx);
    await record(ctx, 'released', e.rec.id);
    return { kind: 'release', id: e.rec.id, fingerprint: e.rec.fingerprint };
  };

  async function check(ctx: CallContext, signal?: AbortSignal, opts?: GateCheckOptions): Promise<GateResult> {
    let settings: ApprovalSettings;
    try {
      settings = await rules.load();
    } catch {
      return refuse(ctx, 'approval_unavailable');
    }
    const resource = resourceOf(ctx, resources);
    let rule = matchRule(settings.rules, ctx.alias, ctx.tool, resource);
    let requestReason: ReasonCode | undefined;
    if (rule === undefined) {
      if (opts?.forceHold !== true) return { kind: 'none' };
      // Taint hold: synthetic rule, default times, no preview.
      rule = { tool: `${ctx.alias}/${ctx.tool}` };
      settings = { ...settings, holdMs: APPROVAL_LIMITS.holdMs.default, graceMs: APPROVAL_LIMITS.graceMs.default };
      requestReason = 'taint_hold';
    }
    if (closed) return refuse(ctx, 'approval_unavailable');
    if (signal?.aborted === true) return refuse(ctx, 'approval_aborted');

    await sweep();
    const key = keyer.keyOf(ctx, resource);
    let e = byKey.get(key);
    try {
      if (e === undefined) {
        const rec = buildRecord({
          ctx,
          rule,
          settings,
          scope: store.scope,
          resource,
          nowMs: now(),
          argsDigest: keyer.argsDigest(ctx.args),
          ownerPid,
        });
        if ((await store.create(rec, settings.maxPending)) === 'full') return refuse(ctx, 'approval_queue_full');
        e = { rec, settings, waiters: 0, consumed: false };
        byKey.set(key, e);
        emit('approval_requested', ctx, requestReason);
        await record(ctx, 'requested', rec.id, requestReason);
      } else if (e.rec.state === 'lapsed') {
        // Reuse a lapsed request: hold again, or release at once if an Allow arrived meanwhile.
        const t = now();
        e.settings = settings;
        e.rec = { ...e.rec, state: 'held', holdUntilMs: t + settings.holdMs, graceUntilMs: t + settings.holdMs + settings.graceMs };
        await store.update(e.rec);
      }
    } catch {
      return refuse(ctx, 'approval_unavailable');
    }

    const entry = e;
    const isAborted = (): boolean => signal?.aborted === true;
    entry.waiters += 1;
    const wake = signal === undefined ? closing.signal : AbortSignal.any([signal, closing.signal]);
    do {
      if (closed || entry.ended === 'approval_unavailable') {
        entry.waiters = Math.max(0, entry.waiters - 1);
        return finishUnavailable(ctx, key, entry);
      }
      if (entry.ended !== undefined) {
        entry.waiters = Math.max(0, entry.waiters - 1);
        const reason = entry.ended === 'released' ? 'approval_timeout' : entry.ended;
        return { kind: 'deny', reason, id: entry.rec.id };
      }
      if (isAborted()) return lapse(ctx, key, entry, 'approval_aborted');
      let d: Awaited<ReturnType<ApprovalStore['decision']>>;
      try {
        d = await store.decision(entry.rec.id);
      } catch {
        entry.waiters = Math.max(0, entry.waiters - 1);
        return finishUnavailable(ctx, key, entry);
      }
      if (d === 'allow') {
        entry.waiters = Math.max(0, entry.waiters - 1);
        return release(ctx, key, entry);
      }
      if (d === 'deny') {
        entry.waiters = Math.max(0, entry.waiters - 1);
        return finish(ctx, key, entry, 'approval_denied');
      }
      const remaining = entry.rec.holdUntilMs - now();
      if (remaining <= 0) break;
      await sleep(Math.min(pollMs, remaining), wake);
    } while (now() < entry.rec.holdUntilMs || closed || isAborted());
    if (closed) {
      entry.waiters = Math.max(0, entry.waiters - 1);
      return finishUnavailable(ctx, key, entry);
    }
    // One last read so an Allow that landed during the final sleep is not lost to a retry.
    try {
      const d = await store.decision(entry.rec.id);
      if (d === 'allow') {
        entry.waiters = Math.max(0, entry.waiters - 1);
        return release(ctx, key, entry);
      }
      if (d === 'deny') {
        entry.waiters = Math.max(0, entry.waiters - 1);
        return finish(ctx, key, entry, 'approval_denied');
      }
    } catch {
      entry.waiters = Math.max(0, entry.waiters - 1);
      return finishUnavailable(ctx, key, entry);
    }
    return lapse(ctx, key, entry, 'approval_timeout');
  }

  return {
    check,
    async close() {
      closed = true;
      for (const e of byKey.values()) e.ended ??= 'approval_unavailable';
      closing.abort();
      byKey.clear();
      try {
        await store.clear();
      } catch {
        // best effort; the process is going away
      }
    },
  };
}
