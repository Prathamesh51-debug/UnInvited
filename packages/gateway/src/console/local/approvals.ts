// Local ApprovalsPort: pending requests and decisions through the file store in `approvalDir`,
// rules through the config file. Only names and the opt-in redacted preview leave this module.
import { createFileAuditSink } from '../../audit.js';
import type { AuditSink } from '../../audit.js';
import { createFileApprovalStore } from '../../approval/file-store.js';
import { createFileRulesSource, writeApprovalSettings } from '../../approval/file-rules-source.js';
import type { ApprovalStore } from '../../approval/types.js';
import { ConsoleError } from '../types.js';
import type { ApprovalsPort, PendingApprovalView } from '../types.js';

/** Scope shared with the `serve` process that uses the same approval directory. */
export const LOCAL_APPROVAL_SCOPE = 'local';

export interface LocalApprovalsOptions {
  configPath: string;
  approvalDir: string;
  auditLog: string;
  now?: () => number;
  /** For tests. Default: appends to `auditLog`. */
  audit?: AuditSink;
  scope?: string;
}

export function createLocalApprovalsPort(o: LocalApprovalsOptions): ApprovalsPort {
  const now = o.now ?? Date.now;
  const scope = o.scope ?? LOCAL_APPROVAL_SCOPE;
  const audit = o.audit ?? createFileAuditSink(o.auditLog);
  const rules = createFileRulesSource(o.configPath);
  let storePromise: Promise<ApprovalStore> | undefined;
  // Opened on first use, so building the backend never touches the directory.
  const store = (): Promise<ApprovalStore> => {
    storePromise ??= createFileApprovalStore(scope, { dir: o.approvalDir, now }).catch((e: unknown) => {
      storePromise = undefined;
      throw e;
    });
    return storePromise;
  };
  const unreadable = (): never => {
    throw new ConsoleError('config_invalid', 500);
  };

  return {
    async list() {
      let records;
      try {
        records = await (await store()).list(now());
      } catch {
        throw new ConsoleError('config_invalid', 500);
      }
      const t = now();
      const pending: PendingApprovalView[] = records
        .filter((r) => r.scope === scope)
        .map((r) => ({
          id: r.id,
          alias: r.alias,
          tool: r.tool,
          ...(r.resource === undefined ? {} : { resource: r.resource }),
          argNames: [...r.argNames],
          ...(r.preview === undefined ? {} : { preview: { ...r.preview } }),
          state: r.state,
          expiresInMs: Math.max(0, (r.state === 'held' ? r.holdUntilMs : r.graceUntilMs) - t),
        }));
      return { pending };
    },
    async decide(id, decision) {
      let s: ApprovalStore;
      let result: 'ok' | 'not_found' | 'already_decided';
      let rec;
      try {
        s = await store();
        rec = (await s.list(now())).find((r) => r.id === id);
        result = await s.decide(scope, id, decision, now());
      } catch {
        throw new ConsoleError('config_invalid', 500);
      }
      if (result === 'not_found') throw new ConsoleError('not_found', 404);
      if (result === 'already_decided') throw new ConsoleError('conflict', 409);
      await audit.write({
        v: 1,
        ts: new Date(now()).toISOString(),
        kind: 'approval',
        ...(rec === undefined ? {} : { alias: rec.alias, tool: rec.tool }),
        reasons: [],
        approvalId: id,
        approvalState: decision === 'allow' ? 'allowed' : 'denied',
      });
      return { id, decision };
    },
    async getSettings() {
      try {
        return await rules.load();
      } catch {
        return unreadable();
      }
    },
    async setSettings(settings) {
      try {
        return await writeApprovalSettings(o.configPath, settings);
      } catch (e) {
        const code = (e as { code?: unknown }).code;
        throw code === 'config_unreadable' ? new ConsoleError('config_invalid', 500) : new ConsoleError('invalid_input', 400);
      }
    },
  };
}
