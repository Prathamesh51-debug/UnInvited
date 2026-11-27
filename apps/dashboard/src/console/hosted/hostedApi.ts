import { ConsoleApiError } from '../consoleApi';

/**
 * Every hosted route the browser calls, in one place. The server (task 6.4) must match this table.
 * `consoleBase` replaces `/api` in the console route table, so `/api/servers` becomes `/api/ws/servers`.
 */
export const HOSTED_ROUTES = {
  /** POST, public, no body. 201 `{ id, key }`; 429 rate limited; 503 capacity. */
  create: '/api/workspaces',
  /** GET, public. 200 `{ hosted: boolean, ephemeral: boolean }`. */
  status: '/api/hosted/status',
  /** Prefix for the console routes, authenticated by the workspace key as a bearer. */
  consoleBase: '/api/ws',
  /** GET with the bearer key. 200 WorkspaceInfo when the key is valid, 401 otherwise. */
  info: '/api/ws/info',
  /** POST with the bearer key, empty JSON body. 200 `{ key }`; the old key stops working. */
  rotate: '/api/ws/key/rotate',
  /** Page path of the scripted scenario dashboard. */
  watch: '/watch',
} as const;

/** The workspace key lives in localStorage and travels only in an Authorization header. */
export const KEY_STORAGE_KEY = 'uninvited.hosted.key';

export interface KeyStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface HostedStatus {
  hosted: boolean;
  ephemeral: boolean;
}

export interface CreatedWorkspace {
  id: string;
  key: string;
}

export interface HostedApi {
  status(): Promise<HostedStatus>;
  createWorkspace(): Promise<CreatedWorkspace>;
  /** True when the server accepts the key. A 401 or 404 gives false; other failures throw. */
  checkKey(key: string): Promise<boolean>;
  rotateKey(key: string): Promise<string>;
}

async function failure(res: Response): Promise<ConsoleApiError> {
  let code = 'error';
  try {
    const parsed = (await res.json()) as { error?: unknown };
    if (typeof parsed.error === 'string') code = parsed.error;
  } catch {
    // not JSON (the capacity response is plain text)
  }
  return new ConsoleApiError(res.status, code);
}

export function createHostedApi(doFetch: typeof fetch = (...a) => fetch(...a)): HostedApi {
  const get = (path: string, key?: string): Promise<Response> => {
    const init: RequestInit = { method: 'GET', credentials: 'omit' };
    if (key !== undefined) init.headers = { Authorization: `Bearer ${key}` };
    return doFetch(path, init);
  };
  return {
    async status() {
      const res = await get(HOSTED_ROUTES.status);
      if (!res.ok) throw await failure(res);
      return (await res.json()) as HostedStatus;
    },
    async createWorkspace() {
      const res = await doFetch(HOSTED_ROUTES.create, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        credentials: 'omit',
      });
      if (!res.ok) throw await failure(res);
      const body = (await res.json()) as { id?: unknown; key?: unknown };
      if (typeof body.id !== 'string' || typeof body.key !== 'string' || body.key === '') {
        throw new ConsoleApiError(res.status, 'bad_response');
      }
      return { id: body.id, key: body.key };
    },
    async checkKey(key) {
      const res = await get(HOSTED_ROUTES.info, key);
      if (res.ok) return true;
      if (res.status === 401 || res.status === 404) return false;
      throw await failure(res);
    },
    async rotateKey(key) {
      const res = await doFetch(HOSTED_ROUTES.rotate, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: '{}',
        credentials: 'omit',
      });
      if (!res.ok) throw await failure(res);
      const body = (await res.json()) as { key?: unknown };
      if (typeof body.key !== 'string' || body.key === '') throw new ConsoleApiError(res.status, 'bad_response');
      return body.key;
    },
  };
}

/** Fixed, human text for a failed hosted call. Never echoes server text. */
export function describeHostedError(err: unknown): string {
  if (err instanceof ConsoleApiError) {
    if (err.status === 429) return 'Too many workspaces were created from your network. Try again later.';
    if (err.status === 503) return 'The service is full right now. Try again later, or watch the demo.';
    return `The request failed (${err.status}).`;
  }
  return 'The service could not be reached.';
}
