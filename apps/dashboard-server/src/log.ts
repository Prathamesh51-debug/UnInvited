/** One JSON line per request. Never headers, bodies, tokens, keys, or full sandbox IDs. */

export interface RequestLog {
  method: string;
  route: string;
  status: number;
  ms: number;
  /** First 6 characters of the sandbox ID, if the route has one. */
  sandbox?: string;
}

export type LogSink = (line: string) => void;

export const stdoutSink: LogSink = (line) => {
  process.stdout.write(`${line}\n`);
};

export function shortId(id: string | undefined): string | undefined {
  return id === undefined ? undefined : id.slice(0, 6);
}

export function formatLog(entry: RequestLog): string {
  const out: Record<string, unknown> = {
    method: entry.method,
    route: entry.route,
    status: entry.status,
    ms: Math.round(entry.ms),
  };
  if (entry.sandbox !== undefined) out['sandbox'] = entry.sandbox.slice(0, 6);
  return JSON.stringify(out);
}
