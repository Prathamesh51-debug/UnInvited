export type Platform = 'win32' | 'posix';
export interface HookEvent {
  tool_name?: unknown;
  tool_input?: unknown;
  cwd?: unknown;
}
export type Decision = { allow: true } | { allow: false; reason: string };
export interface CheckOutcome {
  code: number;
  stdout: string;
}

export function toResource(
  rawPath: string,
  cwd: string,
  platform: Platform,
): { ok: true; resource: string } | { ok: false; reason: 'outside_workspace' };

export function extractPath(input: unknown): string | undefined;

export const PROTECTED: string[];
export function isProtected(resource: string): boolean;
export function blockMessage(reason: string, taskToken?: boolean): string;

export function decide(
  event: HookEvent,
  token: string | undefined,
  runCheck: (resource: string) => CheckOutcome,
  platform?: Platform,
  state?: { status?: unknown },
): Decision;
