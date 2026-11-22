export interface SmokeOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}
export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

export function runSmoke(baseUrl: string, opts?: SmokeOptions): Promise<CheckResult[]>;
