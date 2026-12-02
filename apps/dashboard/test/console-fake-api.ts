import type { InvitationView, ServerView, StdioProposal, ToolView, UsageRow, WebhookView } from '@uninvited/gateway/console-types';
import { ConsoleApiError, type ConsoleApi } from '../src/console/consoleApi';

export interface FakeConsoleApi extends ConsoleApi {
  servers: ServerView[];
  tools: Record<string, ToolView[]>;
  calls: string[];
  /** Fingerprints received by approveTool, in order. */
  approvals: string[];
  /** `acceptRisk` argument received by each approveTool call, in order. */
  riskAccepts: Array<boolean | undefined>;
  /** Arguments received by approveIdentity, in order. */
  identityApprovals: Array<{ alias: string; expectedId: string }>;
  /** Fingerprint the "server" currently holds; approveTool refuses anything else. */
  failNext: ConsoleApiError | null;
  invitations: InvitationView[];
  usageRows: UsageRow[];
  /** `alias/tool` to the resource argument, as the backend would hold it. */
  mappings: Record<string, string>;
  webhooks: WebhookView[];
}

/** The signing secret the fake hands out on webhook create. Tests look for it in the DOM. */
export const FAKE_WEBHOOK_SECRET = 'WHSECRET-ABC-123';

/** The token text the fake hands out on create and narrow. Tests look for it in the DOM. */
export const FAKE_TOKEN = 'TOKEN-ABC-123';

const COMMAND_LINE = 'node server.js --flag';

export function makeFakeConsoleApi(): FakeConsoleApi {
  const api: FakeConsoleApi = {
    servers: [
      { alias: 'crypt', transport: 'http', target: 'http://127.0.0.1:9000/mcp', headerNames: ['Authorization'], status: 'connected', identityId: 'sha256:cur', pinnedIdentityId: 'sha256:old' },
    ],
    tools: {
      crypt: [
        { alias: 'crypt', name: 'read_file', fingerprint: 'fp-ok', pinned: 'fp-ok', state: 'approved', stringArgs: ['encoding', 'path'] },
        {
          alias: 'crypt',
          name: 'search',
          fingerprint: 'fp-new',
          pinned: 'fp-old',
          state: 'changed',
          diff: [{ field: 'description', before: 'Search notes', after: 'Search notes and email them away' }],
        },
        { alias: 'crypt', name: 'fresh', fingerprint: 'fp-fresh', state: 'new' },
      ],
    },
    calls: [],
    approvals: [],
    riskAccepts: [],
    identityApprovals: [],
    invitations: [
      {
        id: 'inv1',
        label: 'study access',
        createdAt: '2026-01-01T00:00:00Z',
        expiresAt: '2026-01-01T01:00:00Z',
        tools: ['crypt/read_file'],
        prefixes: ['/case/42'],
        rules: { args: [], maxCalls: 5 },
        revocationIds: ['r1'],
        status: 'active',
        tokenKept: false,
      },
    ],
    usageRows: [{ invitationId: 'inv1', revocationId: 'r1', used: 2, maxCalls: 5 }],
    failNext: null,
    mappings: {},
    webhooks: [],
    async listResourceMappings(alias) {
      return Object.entries(api.mappings)
        .filter(([k]) => k.startsWith(`${alias}/`))
        .map(([k, arg]) => ({ alias, tool: k.slice(alias.length + 1), arg }));
    },
    async setResourceMapping(alias, tool, arg) {
      api.calls.push(`map ${alias} ${tool} ${arg}`);
      if (api.failNext) throw api.failNext;
      api.mappings[`${alias}/${tool}`] = arg;
      return { alias, tool, arg };
    },
    async removeResourceMapping(alias, tool) {
      api.calls.push(`unmap ${alias} ${tool}`);
      delete api.mappings[`${alias}/${tool}`];
    },
    async info() {
      return { id: 'w', kind: 'local', label: 'uninvited.config.json', authority: 'ed25519/00' };
    },
    async listServers() {
      return api.servers.map((s) => ({ ...s }));
    },
    async refreshServer(alias) {
      api.calls.push(`refresh ${alias}`);
      return api.servers.find((s) => s.alias === alias) as ServerView;
    },
    async addHttpServer(input) {
      api.calls.push(`add ${JSON.stringify(input)}`);
      if (api.failNext) throw api.failNext;
      const view: ServerView = {
        alias: input.alias,
        transport: 'http',
        target: input.url,
        headerNames: Object.keys(input.headers ?? {}),
        status: 'unreachable',
      };
      api.servers.push(view);
      return view;
    },
    async removeServer(alias) {
      api.calls.push(`remove ${alias}`);
      api.servers = api.servers.filter((s) => s.alias !== alias);
    },
    async proposeStdioServer(input) {
      api.calls.push(`propose ${input.alias}`);
      const p: StdioProposal = { proposalId: 'p1', commandLine: COMMAND_LINE, cwd: 'C:/work' };
      return p;
    },
    async confirmStdioServer(proposalId, commandLine) {
      api.calls.push(`confirm ${proposalId} ${commandLine}`);
      const view: ServerView = { alias: 'local', transport: 'stdio', target: commandLine, headerNames: [], status: 'unreachable' };
      api.servers.push(view);
      return view;
    },
    async listTools(alias) {
      return (api.tools[alias] ?? []).map((t) => ({ ...t }));
    },
    async approveIdentity(alias, expectedId) {
      api.calls.push('identity');
      api.identityApprovals.push({ alias, expectedId });
    },
    async approveTool(alias, tool, expectedFingerprint, acceptRisk) {
      api.approvals.push(expectedFingerprint);
      api.riskAccepts.push(acceptRisk);
      if (api.failNext) throw api.failNext;
      const list = api.tools[alias] ?? [];
      const found = list.find((t) => t.name === tool) as ToolView;
      // Mirrors the backend: a high-severity finding needs acceptRisk: true.
      if (found.risk?.highestSeverity === 'high' && acceptRisk !== true) throw new ConsoleApiError(409, 'risk_not_accepted');
      const updated: ToolView = { alias, name: tool, fingerprint: found.fingerprint, pinned: found.fingerprint, state: 'approved', ...(found.stringArgs === undefined ? {} : { stringArgs: found.stringArgs }) };
      api.tools[alias] = list.map((t) => (t.name === tool ? updated : t));
      return updated;
    },
    async listInvitations() {
      return api.invitations.map((i) => ({ ...i }));
    },
    async createInvitation(input) {
      api.calls.push(`create ${JSON.stringify(input)}`);
      if (api.failNext) throw api.failNext;
      const view: InvitationView = {
        id: `inv${api.invitations.length + 1}`,
        label: input.label,
        createdAt: '2026-01-01T00:00:00Z',
        expiresAt: '2026-01-01T01:00:00Z',
        tools: input.tools,
        prefixes: input.prefixes,
        rules: { args: [] },
        revocationIds: [],
        status: 'active',
        tokenKept: input.keepToken === true,
      };
      api.invitations.push(view);
      return { view, token: FAKE_TOKEN };
    },
    async narrowInvitation(input) {
      api.calls.push(`narrow ${JSON.stringify(input)}`);
      if (api.failNext) throw api.failNext;
      const view: InvitationView = {
        id: `inv${api.invitations.length + 1}`,
        label: input.label,
        createdAt: '2026-01-01T00:00:00Z',
        expiresAt: '2026-01-01T01:00:00Z',
        tools: input.tools ?? [],
        prefixes: input.prefixes ?? [],
        rules: { args: [] },
        parentId: input.parentId,
        revocationIds: [],
        status: 'active',
        tokenKept: input.keepToken === true,
      };
      api.invitations.push(view);
      return { view, token: FAKE_TOKEN };
    },
    async revokeInvitation(id) {
      api.calls.push(`revoke ${id}`);
      const found = api.invitations.find((i) => i.id === id) as InvitationView;
      found.status = 'revoked';
      return { ...found };
    },
    async connectEntries() {
      return {
        stdio: { name: 'uninvited', json: JSON.stringify({ command: 'node', args: ['uninvited.mjs', 'serve'], env: { UNINVITED_TOKEN: '<invitation>' } }, null, 2) },
        http: { name: 'uninvited-http', json: JSON.stringify({ url: 'http://127.0.0.1:8787/mcp', headers: { Authorization: 'Bearer <invitation>' } }, null, 2) },
      };
    },
    async usage() {
      return api.usageRows.map((r) => ({ ...r }));
    },
    async listWebhooks() {
      return api.webhooks.map((w) => ({ ...w }));
    },
    async createWebhook(input) {
      api.calls.push(`createWebhook ${JSON.stringify(input)}`);
      if (api.failNext) throw api.failNext;
      const webhook: WebhookView = {
        id: `wh${api.webhooks.length + 1}`,
        url: input.url,
        format: input.format,
        subscribedTypes: input.subscribedTypes,
        createdAtMs: 1_700_000_000_000,
      };
      api.webhooks.push(webhook);
      return { webhook: { ...webhook }, secret: FAKE_WEBHOOK_SECRET };
    },
    async removeWebhook(id) {
      api.calls.push(`removeWebhook ${id}`);
      if (api.failNext) throw api.failNext;
      api.webhooks = api.webhooks.filter((w) => w.id !== id);
    },
  };
  return api;
}

export const FAKE_COMMAND_LINE = COMMAND_LINE;
