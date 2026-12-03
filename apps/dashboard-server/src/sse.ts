import type { IncomingMessage, ServerResponse } from 'node:http';
import { writeSseFrame } from '@uninvited/gateway';
import type { Registry, SandboxEvent } from './registry.js';

export function formatSseEvent(e: SandboxEvent): string {
  return `id: ${e.id}\nevent: ${e.type}\ndata: ${JSON.stringify(e.data)}\n\n`;
}

export function parseLastEventId(raw: string | string[] | undefined): number {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (v === undefined || !/^[0-9]{1,15}$/.test(v)) return 0;
  return Number(v);
}

export interface SseOptions {
  keepAliveMs: number;
}

/**
 * Starts an SSE response for the sandbox. Returns a stop function, or undefined when the registry refuses the
 * subscription (nothing has been written then). Keep-alive comments do not touch the registry, so they never
 * extend the sandbox TTL.
 */
export function openSse(
  req: IncomingMessage,
  res: ServerResponse,
  registry: Registry,
  id: string,
  opts: SseOptions,
): (() => void) | undefined {
  const lastId = parseLastEventId(req.headers['last-event-id']);
  let started = false;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let unsubscribe: (() => void) | undefined;
  const start = (): void => {
    if (started) return;
    started = true;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    });
  };
  const write = (frame: string): void => {
    if (!stopped && !writeSseFrame(res, frame)) stop();
  };
  const subscription = registry.subscribe(id, lastId, (e) => {
    start();
    write(formatSseEvent(e));
  }, stop);
  if (subscription === undefined) return undefined;
  if (stopped) {
    subscription();
    return stop;
  }
  unsubscribe = subscription;
  res.on('close', stop);
  start();
  write(': connected\n\n');
  if (!stopped) timer = setInterval(() => write(': keep-alive\n\n'), opts.keepAliveMs);
  function stop(): void {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    unsubscribe?.();
    if (!res.writableEnded && !res.destroyed) res.end();
  }
  return stop;
}
