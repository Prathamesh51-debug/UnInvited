// RulesSource over the gateway config file, and the writer the console uses. Default deny:
// an unreadable or invalid file makes load() reject, and the gate then denies.
import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseApprovalSettings, settingsObject } from './rules.js';
import type { ApprovalSettings, RulesSource } from './types.js';

const MAX_BYTES = 256 * 1024;

export class ApprovalConfigError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'ApprovalConfigError';
    this.code = code;
  }
}

function settingsFromText(text: string): ApprovalSettings {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ApprovalConfigError('config_unreadable');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ApprovalConfigError('config_unreadable');
  const parsed = parseApprovalSettings((raw as Record<string, unknown>)['approvals'] ?? {});
  if (!parsed.ok) throw new ApprovalConfigError(parsed.error);
  return parsed.settings;
}

/** Re-reads the file when its mtime or size changes; otherwise returns the cached settings. */
export function createFileRulesSource(configPath: string): RulesSource {
  const file = path.resolve(configPath);
  let cache: { key: string; settings: ApprovalSettings } | undefined;
  return {
    async load() {
      let key: string;
      try {
        const st = await stat(file);
        if (st.size > MAX_BYTES) throw new Error('too large');
        key = `${st.mtimeMs}:${st.size}`;
      } catch {
        cache = undefined;
        throw new ApprovalConfigError('config_unreadable');
      }
      if (cache?.key === key) return cache.settings;
      let text: string;
      try {
        text = await readFile(file, 'utf8');
      } catch {
        cache = undefined;
        throw new ApprovalConfigError('config_unreadable');
      }
      try {
        const settings = settingsFromText(text);
        cache = { key, settings };
        return settings;
      } catch (e) {
        cache = undefined;
        throw e;
      }
    },
  };
}

/** Validates, then replaces only the `approvals` key of the config file (atomic rename). */
export async function writeApprovalSettings(configPath: string, settings: ApprovalSettings): Promise<ApprovalSettings> {
  const parsed = parseApprovalSettings(settings);
  if (!parsed.ok) throw new ApprovalConfigError(parsed.error);
  const file = path.resolve(configPath);
  let raw: unknown;
  try {
    const text = await readFile(file, 'utf8');
    if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) throw new Error('too large');
    raw = JSON.parse(text);
  } catch {
    throw new ApprovalConfigError('config_unreadable');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ApprovalConfigError('config_unreadable');
  const next = { ...(raw as Record<string, unknown>), approvals: settingsObject(parsed.settings) };
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  await rename(tmp, file);
  return parsed.settings;
}
