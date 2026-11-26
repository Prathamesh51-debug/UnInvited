import type { ServerView, StdioProposal, ToolView } from '@uninvited/gateway/console-types';
import { ConsoleApiError, type ConsoleApi } from '../src/console/consoleApi';

export interface FakeConsoleApi extends ConsoleApi {
  servers: ServerView[];
  tools: Record<string, ToolView[]>;
  calls: string[];
  /** Fingerprints received by approveTool, in order. */
  approvals: string[];
  /** Fingerprint the "server" currently holds; approveTool refuses anything else. */
  failNext: ConsoleApiError | null;
}

const COMMAND_LINE = 'node server.js --flag';

export function makeFakeConsoleApi(): FakeConsoleApi {
  const api: FakeConsoleApi = {
    servers: [
      { alias: 'crypt', transport: 'http', target: 'http://127.0.0.1:9000/mcp', headerNames: ['Authorization'], status: 'connected' },
    ],
    tools: {
      crypt: [
        { alias: 'crypt', name: 'read_file', fingerprint: 'fp-ok', pinned: 'fp-ok', state: 'approved' },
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
    failNext: null,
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
    async approveIdentity() {
      api.calls.push('identity');
    },
    async approveTool(alias, tool, expectedFingerprint) {
      api.approvals.push(expectedFingerprint);
      if (api.failNext) throw api.failNext;
      const list = api.tools[alias] ?? [];
      const found = list.find((t) => t.name === tool) as ToolView;
      const updated: ToolView = { alias, name: tool, fingerprint: found.fingerprint, pinned: found.fingerprint, state: 'approved' };
      api.tools[alias] = list.map((t) => (t.name === tool ? updated : t));
      return updated;
    },
  };
  return api;
}

export const FAKE_COMMAND_LINE = COMMAND_LINE;
