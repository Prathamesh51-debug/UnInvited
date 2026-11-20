import type { AgentId, AuditView, ScenarioTrace, TraceStep } from '@uninvited/scenarios/trace';

export type SandboxEvent =
  | { id: number; type: 'run_started'; data: { scenario: string; title?: string } }
  | { id: number; type: 'trace'; data: TraceStep }
  | { id: number; type: 'audit'; data: { agent: AgentId; event: AuditView } }
  | { id: number; type: 'run_finished'; data: { scenario?: string; allowed?: number; denied?: number } }
  | { id: number; type: 'reset'; data: unknown };

export const EVENT_TYPES = ['run_started', 'trace', 'audit', 'run_finished', 'reset'] as const;

export interface DashboardApi {
  scenarios(): Promise<{ name: string; title: string }[]>;
  createSandbox(): Promise<string>;
  runScenario(id: string, name: string): Promise<ScenarioTrace>;
  reset(id: string): Promise<void>;
  openEvents(id: string, onEvent: (e: SandboxEvent) => void, onError: () => void): () => void;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter?: number;
  constructor(status: number, code: string, retryAfter?: number) {
    super(`HTTP ${status} ${code}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    if (retryAfter !== undefined) this.retryAfter = retryAfter;
  }
}

export interface EventSourceLike {
  addEventListener(type: string, listener: (ev: { data: string; lastEventId?: string }) => void): void;
  onerror: ((ev: unknown) => void) | null;
  close(): void;
}

export interface ApiOptions {
  fetch?: typeof fetch;
  EventSource?: new (url: string) => EventSourceLike;
  baseUrl?: string;
}

export function createApi(options: ApiOptions = {}): DashboardApi {
  const doFetch = options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const base = options.baseUrl ?? '';
  const ES = options.EventSource ?? (globalThis as { EventSource?: new (url: string) => EventSourceLike }).EventSource;

  async function request(method: string, path: string): Promise<Response> {
    const res = await doFetch(base + path, { method });
    if (!res.ok) {
      let code = 'error';
      try {
        const body = (await res.json()) as { error?: unknown };
        if (typeof body.error === 'string') code = body.error;
      } catch {
        // body is not JSON; keep the generic code
      }
      const raw = res.headers.get('Retry-After');
      const secs = raw === null ? NaN : Number(raw);
      throw new ApiError(res.status, code, Number.isFinite(secs) ? secs : undefined);
    }
    return res;
  }

  const sbx = (id: string) => `/api/sandbox/${encodeURIComponent(id)}`;

  return {
    async scenarios() {
      return (await (await request('GET', '/api/scenarios')).json()) as { name: string; title: string }[];
    },
    async createSandbox() {
      return ((await (await request('POST', '/api/sandbox')).json()) as { id: string }).id;
    },
    async runScenario(id, name) {
      return (await (await request('POST', `${sbx(id)}/scenario/${encodeURIComponent(name)}`)).json()) as ScenarioTrace;
    },
    async reset(id) {
      await request('POST', `${sbx(id)}/reset`);
    },
    openEvents(id, onEvent, onError) {
      if (!ES) throw new Error('EventSource is not available');
      const es = new ES(base + `${sbx(id)}/events`);
      for (const type of EVENT_TYPES) {
        es.addEventListener(type, (ev) => {
          let data: unknown;
          try {
            data = JSON.parse(ev.data);
          } catch {
            onError();
            return;
          }
          onEvent({ id: Number(ev.lastEventId ?? 0), type, data } as SandboxEvent);
        });
      }
      es.onerror = () => onError();
      return () => es.close();
    },
  };
}
