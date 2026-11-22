export interface Allowlist {
  paths: string[];
  strings: string[];
}
export interface Finding {
  rule: string;
  path: string;
  line: number;
}

export function scanLine(line: string, path: string, lineNo: number, allow: Allowlist): Finding[];
export function scanPath(path: string, allow: Allowlist): Finding[];
export function isAllowedPath(path: string, allow: Allowlist): boolean;
export function formatFinding(finding: Finding, commit: string): string;
export function parseAllowlist(text: string): Allowlist;
