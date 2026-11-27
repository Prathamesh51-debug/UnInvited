import type { AuditQuery, AuditRow, LiveEvent, LiveSourceStatus } from '@uninvited/gateway/console-types';
import { ConsoleApiError } from './consoleApi';
import { createFrameParser, parseLiveEvent } from './liveModel';

/** What the Live view calls. The HTTP version below and the test fake implement it. */
export interface LiveApi {
  auditHistory(query: AuditQuery): Promise<AuditRow[]>;
  /** Points the console at a gateway's /events. The optional gateway session is sent in the body only. */
  configureSource(url: string, session?: string): Promise<LiveSourceStatus>;
  disconnectSource(): Promise<LiveSourceStatus>;
  /**
   * Reads the console's live relay until it ends or `signal` aborts. Resolves when the stream
   * closes; rejects with ConsoleApiError when the server refuses it.
   */
  stream(onEvent: (e: LiveEvent) => void, onOpen: () => void, signal: AbortSignal): Promise<void>;
}

export interface HttpLiveOptions {
  session: string;
  fetch?: typeof fetch;
  onUnauthorized?: () => void;
  /** Route prefix replacing `/api`. The hosted app passes `/api/ws`. */
  base?: string;
}

/**
 * EventSource cannot send an Authorization header, so the stream is read with fetch. The console
 * session travels in the header only, never in a URL.
 */
export function createLiveApi(options: HttpLiveOptions): LiveApi {
  const doFetch = options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));

  const base = options.base ?? '/api';
  const rebase = (p: string): string => base + p.slice('/api'.length);

  async function call<T>(method: string, apiPath: string, body?: unknown): Promise<T> {
    const path = rebase(apiPath);
    const headers: Record<string, string> = { Authorization: `Bearer ${options.session}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const init: RequestInit = { method, headers, credentials: 'omit' };
    if (body !== undefined) init.body = JSON.stringify(body);
    const res = await doFetch(path, init);
    if (!res.ok) {
      let code = 'error';
      try {
        const parsed = (await res.json()) as { error?: unknown };
        if (typeof parsed.error === 'string') code = parsed.error;
      } catch {
        // not JSON
      }
      if (res.status === 401) options.onUnauthorized?.();
      throw new ConsoleApiError(res.status, code);
    }
    const text = await res.text();
    return (text === '' ? undefined : JSON.parse(text)) as T;
  }

  return {
    auditHistory(q) {
      const p = new URLSearchParams();
      if (q.kind !== undefined) p.set('kind', q.kind);
      if (q.tool !== undefined) p.set('tool', q.tool);
      if (q.server !== undefined) p.set('server', q.server);
      if (q.limit !== undefined) p.set('limit', String(q.limit));
      const qs = p.toString();
      return call('GET', qs === '' ? '/api/audit' : `/api/audit?${qs}`);
    },
    configureSource: (url, session) =>
      call('POST', '/api/live/source', session === undefined || session === '' ? { url } : { url, session }),
    disconnectSource: () => call('DELETE', '/api/live/source'),
    async stream(onEvent, onOpen, signal) {
      const res = await doFetch(rebase('/api/live'), {
        method: 'GET',
        headers: { Authorization: `Bearer ${options.session}`, Accept: 'text/event-stream' },
        credentials: 'omit',
        signal,
      });
      if (!res.ok || res.body === null) {
        if (res.status === 401) options.onUnauthorized?.();
        throw new ConsoleApiError(res.status, 'error');
      }
      onOpen();
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const feed = createFrameParser();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          for (const data of feed(decoder.decode(value, { stream: true }))) {
            const e = parseLiveEvent(data);
            if (e !== null) onEvent(e);
          }
        }
      } finally {
        reader.releaseLock();
      }
    },
  };
}
