// Hosted approvals port and rules source for one workspace.
//
// Pending requests live in the ApprovalStore handed in (memory, owned by the gateway cache, so a
// restart denies every hold). Rules persist in the workspace's `StoredConfig.approvals`. Rule edits do
// not call `onChange`: the gate reads rules on every matching decision, so no gateway rebuild is needed.
// Isolation: the store's scope is the workspace id, and `decide` passes the same id, so another
// workspace's request is `not_found`.
import { defaultApprovalSettings } from '../approval/empty-port.js';
import { parseApprovalSettings, settingsObject } from '../approval/rules.js';
import type { ApprovalSettings, ApprovalStore, ApprovalsPort, PendingApprovalView, RulesSource } from '../approval/types.js';
import type { AuditEvent } from '../audit.js';
import { withMutex } from '../console/local/ports.js';
import { ConsoleError } from '../console/types.js';
import type { WorkspaceData } from './store.js';

export interface HostedApprovalsOptions {
  workspaceId: string;
  data: WorkspaceData;
  /** The workspace's pending-request store; its scope must be the workspace id. */
  store: ApprovalStore;
  now?: () => Date;
}

export interface HostedApprovals {
  port: ApprovalsPort;
  rules: RulesSource;
}

export function createHostedApprovals(o: HostedApprovalsOptions): HostedApprovals {
  const now = o.now ?? (() => new Date());
  const id = o.workspaceId;

  async function load(): Promise<ApprovalSettings> {
    const stored = (await o.data.config.load()).approvals;
    if (stored === undefined) return defaultApprovalSettings();
    const parsed = parseApprovalSettings(settingsObject(stored));
    if (!parsed.ok) throw new Error('stored approval settings are invalid');
    return parsed.settings;
  }

  const port: ApprovalsPort = {
    async list() {
      const t = now().getTime();
      const records = await o.store.list(t);
      const pending: PendingApprovalView[] = records.map((r) => ({
        id: r.id,
        alias: r.alias,
        tool: r.tool,
        ...(r.resource === undefined ? {} : { resource: r.resource }),
        argNames: r.argNames,
        ...(r.preview === undefined ? {} : { preview: r.preview }),
        state: r.state,
        expiresInMs: Math.max(0, (r.state === 'held' ? r.holdUntilMs : r.graceUntilMs) - t),
      }));
      return { pending };
    },

    async decide(requestId, decision) {
      const t = now().getTime();
      const rec = (await o.store.list(t)).find((r) => r.id === requestId);
      if (rec === undefined) throw new ConsoleError('not_found', 404);
      const result = await o.store.decide(id, requestId, decision, t);
      if (result === 'not_found') throw new ConsoleError('not_found', 404);
      if (result === 'already_decided') throw new ConsoleError('conflict', 409);
      const line: AuditEvent = {
        v: 1,
        ts: now().toISOString(),
        kind: 'approval',
        alias: rec.alias,
        tool: rec.tool,
        reasons: [],
        approvalId: requestId,
        approvalState: decision === 'allow' ? 'allowed' : 'denied',
      };
      try {
        await o.data.audit.append(JSON.stringify(line));
      } catch {
        process.stderr.write('uninvited: audit write failed\n');
      }
      return { id: requestId, decision };
    },

    async getSettings() {
      try {
        return await load();
      } catch {
        throw new ConsoleError('config_invalid', 500);
      }
    },

    async setSettings(settings) {
      const parsed = parseApprovalSettings(settings);
      if (!parsed.ok) throw new ConsoleError('invalid_input', 400);
      return withMutex(`hosted:${id}:config`, async () => {
        const current = await o.data.config.load();
        await o.data.config.save({ ...current, approvals: parsed.settings });
        return parsed.settings;
      });
    },
  };

  return { port, rules: { load } };
}
