// Taint rule: tool classification and the per-gateway taint flag. Pure; no I/O.
// The tracker has no clear method on purpose (requirement 2.4): a gateway keeps its taint until it is closed.
import type { HttpServerConfig, StdioServerConfig } from './config.js';
import { expandPresets, isPresetName, TAINT_PRESETS } from './taint-presets.js';

/** Parsed `taint` section (defaults applied by the config parser). */
export interface TaintConfig {
  mode: 'approve' | 'deny';
  /** Tool patterns: `alias/tool` or `alias/*`. */
  sources: string[];
  sinks: string[];
  allowAfterTaint: string[];
  unlabeled: 'ignore' | 'sink';
  presets: string[];
}

export interface TaintRole {
  source: boolean;
  sink: boolean;
  /** Matches `allowAfterTaint`: never held or denied because of taint. */
  exempt: boolean;
}

function matches(list: readonly string[], alias: string, tool: string): boolean {
  return list.includes(`${alias}/${tool}`) || list.includes(`${alias}/*`);
}

/**
 * Role of one tool. Presets apply only to the server whose alias equals the preset name.
 * An unlabeled tool is a sink only when `unlabeled` is `sink` and the server is risky.
 */
export function classifyTool(cfg: TaintConfig, alias: string, tool: string, risky: boolean): TaintRole {
  const preset = isPresetName(alias) && cfg.presets.includes(alias) ? expandPresets([alias]) : undefined;
  const source = matches(cfg.sources, alias, tool) || (preset !== undefined && matches(preset.sources, alias, tool));
  const labeledSink = matches(cfg.sinks, alias, tool) || (preset !== undefined && matches(preset.sinks, alias, tool));
  const unlabeled = !source && !labeledSink;
  const sink = labeledSink || (unlabeled && cfg.unlabeled === 'sink' && risky);
  return { source, sink, exempt: matches(cfg.allowAfterTaint, alias, tool) };
}

/**
 * A server is risky when it is remote (`http`), or a stdio server with neither an `identityDir`
 * nor a pin in the lockfile (`pinned`).
 */
export function isRiskyServer(server: StdioServerConfig | HttpServerConfig, pinned: boolean): boolean {
  if (server.transport === 'http') return true;
  return server.identityDir === undefined && !pinned;
}

export interface TaintTracker {
  readonly tainted: boolean;
  /** Sets the flag. Idempotent. */
  mark(): void;
}

export function createTaintTracker(): TaintTracker {
  let tainted = false;
  return Object.freeze({
    get tainted() {
      return tainted;
    },
    mark() {
      tainted = true;
    },
  });
}

/** Names of all built-in presets, for config validation messages. */
export const PRESET_NAMES: readonly string[] = Object.freeze(Object.keys(TAINT_PRESETS));
