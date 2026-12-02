// Built-in taint labels for known servers. Pure data plus one expander; no I/O.
//
// Tool names were checked on 2026-12-02 against each server's published list:
//   github    github/github-mcp-server README, "Tools" section (every name below is listed there).
//   supabase  supabase.com/docs/guides/ai-tools/mcp (execute_sql, list_tables, query_logs,
//             get_advisors, get_publishable_keys, search_docs, apply_migration, deploy_edge_function).
//   crypt     packages/demo-servers/src/crypt-files.ts (list_files, read_file).
//   mail      packages/demo-servers/src/mailer-export.ts (send_export).
//   sentry    Only search_errors, search_traces, search_logs, search_issues are named in the
//             getsentry/sentry-mcp README. The full list was not found, so the rest is `sentry/*`.
//   slack     docs.slack.dev/ai/slack-mcp-server names only slack_get_file_upload_url and
//             slack_complete_file_upload. The remaining tool names were not found, so they are `slack/*`.
// Unverified wildcards (`sentry/*`, `slack/*`) are listed in UNVERIFIED_PRESET_PATTERNS.
//
// `supabase/execute_sql` is both a source and a sink and is deliberately not in any
// `allowAfterTaint`: after taint each call to it is held. The operator adds the exception.

export type PresetName = 'github' | 'sentry' | 'supabase' | 'slack' | 'crypt' | 'mail';

export interface TaintPreset {
  sources: string[];
  sinks: string[];
}

function patterns(alias: PresetName, tools: readonly string[]): string[] {
  return tools.map((t) => `${alias}/${t}`);
}

export const github: TaintPreset = {
  sources: patterns('github', [
    'get_file_contents',
    'get_repository_tree',
    'get_commit',
    'list_commits',
    'issue_read',
    'list_issues',
    'search_issues',
    'pull_request_read',
    'list_pull_requests',
    'search_pull_requests',
    'search_code',
    'search_commits',
    'get_gist',
    'list_gists',
    'get_job_logs',
    'get_discussion',
    'get_discussion_comments',
    'list_discussions',
    'get_notification_details',
    'list_notifications',
  ]),
  sinks: patterns('github', [
    'add_issue_comment',
    'update_issue_comment',
    'issue_write',
    'sub_issue_write',
    'create_pull_request',
    'update_pull_request',
    'merge_pull_request',
    'pull_request_review_write',
    'add_comment_to_pending_review',
    'add_reply_to_pull_request_comment',
    'discussion_comment_write',
    'create_or_update_file',
    'push_files',
    'delete_file',
    'create_branch',
    'create_repository',
    'fork_repository',
    'create_gist',
    'update_gist',
    'actions_run_trigger',
  ]),
};

export const sentry: TaintPreset = {
  sources: ['sentry/*'],
  sinks: [],
};

export const supabase: TaintPreset = {
  sources: patterns('supabase', ['execute_sql', 'list_tables', 'query_logs', 'get_publishable_keys']),
  sinks: patterns('supabase', ['execute_sql', 'apply_migration', 'deploy_edge_function']),
};

export const slack: TaintPreset = {
  sources: ['slack/*'],
  sinks: ['slack/*', 'slack/slack_get_file_upload_url', 'slack/slack_complete_file_upload'],
};

export const crypt: TaintPreset = {
  sources: patterns('crypt', ['read_file', 'list_files']),
  sinks: [],
};

export const mail: TaintPreset = {
  sources: [],
  sinks: patterns('mail', ['send_export']),
};

export const TAINT_PRESETS: Readonly<Record<PresetName, TaintPreset>> = Object.freeze({
  github,
  sentry,
  supabase,
  slack,
  crypt,
  mail,
});

/** Patterns whose tool names could not be verified against a published list (checked 2026-12-02). */
export const UNVERIFIED_PRESET_PATTERNS: readonly string[] = Object.freeze(['sentry/*', 'slack/*']);

export function isPresetName(name: string): name is PresetName {
  return Object.hasOwn(TAINT_PRESETS, name);
}

/**
 * Source and sink patterns of the named presets, each written for the preset's own alias.
 * Unknown names, and presets whose alias is not in `aliases` (when given), are skipped:
 * the config parser rejects them, so this never throws.
 */
export function expandPresets(
  presets: readonly string[] | undefined,
  aliases?: ReadonlySet<string>,
): { sources: string[]; sinks: string[] } {
  const sources = new Set<string>();
  const sinks = new Set<string>();
  for (const name of presets ?? []) {
    if (!isPresetName(name)) continue;
    if (aliases !== undefined && !aliases.has(name)) continue;
    const p = TAINT_PRESETS[name];
    for (const s of p.sources) sources.add(s);
    for (const s of p.sinks) sinks.add(s);
  }
  return { sources: [...sources], sinks: [...sinks] };
}
