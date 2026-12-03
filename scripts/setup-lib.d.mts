export const MIN_NODE_MAJOR: number;
export const DEFAULT_CONFIG: string;
export const TOKEN_FILE: string;
export const EXIT: { readonly ok: 0; readonly commandFailed: 1; readonly badInput: 2; readonly fileSystem: 3 };
export interface SetupOptions {
  configPath: string;
  keyDir?: string;
  session?: string;
}
export type ParsedArgs = { ok: true; options: SetupOptions } | { ok: false; message: string };
export interface SetupStep {
  name: string;
  command: string;
  env: Record<string, string>;
}
export interface RunResult {
  code: number;
  stdout?: string;
}
export type Runner = (command: string, o: { cwd: string; env: Record<string, string> }) => Promise<RunResult>;
export interface SetupIo {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
}
export interface SetupDeps {
  runner: Runner;
  cwd: string;
  configPath?: string;
  keyDir?: string;
  session?: string;
  io: SetupIo;
  nodeVersion?: string;
  restrict?: (target: string, isDir: boolean) => Promise<void>;
  platform?: string;
  /** Injected pin helper (tests); default loads packages/gateway/dist/pin-defaults.js, skipped if absent. */
  pinDefaults?: PinDefaults | null;
}
export interface PinDefaults {
  npxPinWarning(server: unknown): { alias: string; pkg: string; suggestion: string } | undefined;
  suggestIdentityDir(server: unknown, baseDir: string): Promise<{ ok: true; dir: string } | { ok: false; reason: string }>;
}
export function loadPinDefaults(cwd: string): Promise<PinDefaults | null>;
export function pinNotes(configText: string, baseDir: string, helper: PinDefaults): Promise<string[]>;
export function checkNodeVersion(versionString: string, minMajor: number, minMinor?: number, minPatch?: number): { ok: boolean; detail: string };
export function parseArgs(argv: string[]): ParsedArgs;
export function planPrepareSteps(options: SetupOptions, configExists: boolean): SetupStep[];
export function planServerSteps(options: SetupOptions, aliases: readonly string[], tools: readonly string[]): SetupStep[];
export function readServerPlan(configText: string): { aliases: string[]; tools: string[] } | null;
export function mcpEntryText(o: { binPath: string; configPath: string; tokenPath: string; keyDir?: string; session?: string }): string;
export function restrictWindowsPath(target: string, isDir: boolean): Promise<void>;
export function writeOwnerOnly(
  filePath: string,
  text: string,
  o?: { platform?: string; restrict?: (target: string, isDir: boolean) => Promise<void> },
): Promise<void>;
export function setup(opts: SetupDeps): Promise<0 | 1 | 2 | 3>;
