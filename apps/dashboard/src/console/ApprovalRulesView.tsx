import { useEffect, useRef, useState } from 'react';
import type { ApprovalRule, ApprovalSettings } from '@uninvited/gateway/console-types';
import { ConsoleApiError, describeError } from './consoleApi';
import type { ApprovalsApi } from './approvalsApi';

/** Mirrors `APPROVAL_LIMITS` in the gateway. The server stays the authority; this only explains early. */
export const RULE_LIMITS = {
  holdMs: { min: 1000, max: 120_000 },
  graceMs: { min: 5000, max: 300_000 },
  maxPending: { min: 1, max: 100 },
  maxRules: 50,
} as const;

/** The closed error codes of the settings parser. */
export type RuleErrorCode =
  | 'settings_invalid'
  | 'unknown_key'
  | 'nul_character'
  | 'tool_pattern_invalid'
  | 'resource_prefix_invalid'
  | 'too_many_rules'
  | 'number_out_of_bounds';

export const RULE_ERROR_TEXT: Record<RuleErrorCode, string> = {
  settings_invalid: 'The settings are not valid.',
  unknown_key: 'The settings contain a field this version does not know.',
  nul_character: 'A value contains a NUL character.',
  tool_pattern_invalid: 'Use alias/tool or alias/* (letters, digits, _ - . only).',
  resource_prefix_invalid: 'Use an absolute path that ends with /, such as /case/42/. No .. or encoded separators.',
  too_many_rules: `At most ${RULE_LIMITS.maxRules} rules.`,
  number_out_of_bounds: 'Enter a whole number inside the bounds shown.',
};

const TOOL_PATTERN = /^[A-Za-z0-9_-]{1,64}\/([A-Za-z0-9_.-]{1,100}|\*)$/;

function isRuleCode(code: string): code is RuleErrorCode {
  return Object.hasOwn(RULE_ERROR_TEXT, code);
}

/** Early check of one resource prefix. Returns an error code or null. */
export function checkPrefix(prefix: string): RuleErrorCode | null {
  if (prefix === '') return null;
  if (prefix.includes('\0')) return 'nul_character';
  if (!prefix.startsWith('/') || !prefix.endsWith('/') || prefix.includes('\\') || /%/.test(prefix)) {
    return 'resource_prefix_invalid';
  }
  const segs = prefix.slice(1, -1).split('/');
  if (prefix !== '/' && segs.some((s) => s === '' || s === '.' || s === '..')) return 'resource_prefix_invalid';
  return null;
}

interface RuleRow {
  key: number;
  tool: string;
  prefix: string;
  preview: boolean;
}

interface Draft {
  rules: RuleRow[];
  holdMs: string;
  graceMs: string;
  maxPending: string;
}

type NumField = 'holdMs' | 'graceMs' | 'maxPending';

interface Problems {
  rules: Map<number, { tool?: RuleErrorCode; prefix?: RuleErrorCode }>;
  numbers: Partial<Record<NumField, RuleErrorCode>>;
  list?: RuleErrorCode;
}

function checkNumber(text: string, b: { min: number; max: number }): RuleErrorCode | null {
  if (!/^\d{1,9}$/.test(text.trim())) return 'number_out_of_bounds';
  const n = Number(text.trim());
  return n < b.min || n > b.max ? 'number_out_of_bounds' : null;
}

function validate(d: Draft): Problems {
  const p: Problems = { rules: new Map(), numbers: {} };
  if (d.rules.length > RULE_LIMITS.maxRules) p.list = 'too_many_rules';
  for (const r of d.rules) {
    const e: { tool?: RuleErrorCode; prefix?: RuleErrorCode } = {};
    if (!TOOL_PATTERN.test(r.tool.trim())) e.tool = 'tool_pattern_invalid';
    const pe = checkPrefix(r.prefix.trim());
    if (pe !== null) e.prefix = pe;
    if (e.tool !== undefined || e.prefix !== undefined) p.rules.set(r.key, e);
  }
  for (const f of ['holdMs', 'graceMs', 'maxPending'] as const) {
    const e = checkNumber(d[f], RULE_LIMITS[f]);
    if (e !== null) p.numbers[f] = e;
  }
  return p;
}

function hasProblems(p: Problems): boolean {
  return p.list !== undefined || p.rules.size > 0 || Object.keys(p.numbers).length > 0;
}

let nextKey = 1;

function toDraft(s: ApprovalSettings): Draft {
  return {
    rules: s.rules.map((r) => ({ key: nextKey++, tool: r.tool, prefix: r.resourcePrefix ?? '', preview: r.preview === true })),
    holdMs: String(s.holdMs),
    graceMs: String(s.graceMs),
    maxPending: String(s.maxPending),
  };
}

function toSettings(d: Draft): ApprovalSettings {
  const rules: ApprovalRule[] = d.rules.map((r) => {
    const rule: ApprovalRule = { tool: r.tool.trim() };
    if (r.prefix.trim() !== '') rule.resourcePrefix = r.prefix.trim();
    if (r.preview) rule.preview = true;
    return rule;
  });
  return { rules, holdMs: Number(d.holdMs), graceMs: Number(d.graceMs), maxPending: Number(d.maxPending) };
}

function seconds(ms: number): string {
  return ms >= 60_000 ? `${ms / 60_000} min` : `${ms / 1000} s`;
}

const NUMBER_FIELDS: { field: NumField; label: string; hint: string }[] = [
  {
    field: 'holdMs',
    label: 'Hold window (ms)',
    hint: `How long a call waits for your answer before it is denied. ${RULE_LIMITS.holdMs.min} to ${RULE_LIMITS.holdMs.max} ms (${seconds(RULE_LIMITS.holdMs.min)} to ${seconds(RULE_LIMITS.holdMs.max)}).`,
  },
  {
    field: 'graceMs',
    label: 'Decide window (ms)',
    hint: `How long a lapsed request can still be allowed, so a retry goes through. ${RULE_LIMITS.graceMs.min} to ${RULE_LIMITS.graceMs.max} ms (${seconds(RULE_LIMITS.graceMs.min)} to ${seconds(RULE_LIMITS.graceMs.max)}).`,
  },
  {
    field: 'maxPending',
    label: 'Most requests at once',
    hint: `Held plus lapsed requests allowed together. ${RULE_LIMITS.maxPending.min} to ${RULE_LIMITS.maxPending.max}.`,
  },
];

/**
 * Edits the approval rules and windows. Nothing is sent until the person presses Save.
 * Problems show next to the field with the parser's closed error codes.
 */
export function ApprovalRulesView({ api }: { api: ApprovalsApi }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loadError, setLoadError] = useState('');
  const [problems, setProblems] = useState<Problems | null>(null);
  const [serverCode, setServerCode] = useState<RuleErrorCode | null>(null);
  const [message, setMessage] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const summaryRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    api
      .getSettings()
      .then((s) => {
        if (mounted.current) setDraft(toDraft(s));
      })
      .catch((err: unknown) => {
        if (mounted.current) setLoadError(describeError(err));
      });
    return () => {
      mounted.current = false;
    };
  }, [api]);

  useEffect(() => {
    if (attempt > 0) summaryRef.current?.focus();
  }, [attempt]);

  const change = (next: Draft) => {
    setDraft(next);
    setDirty(true);
    setMessage('');
  };

  const save = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (draft === null) return;
    const found = validate(draft);
    setServerCode(null);
    setProblems(found);
    if (hasProblems(found)) {
      setMessage('');
      setAttempt((n) => n + 1);
      return;
    }
    setBusy(true);
    try {
      const saved = await api.setSettings(toSettings(draft));
      if (!mounted.current) return;
      setDraft(toDraft(saved));
      setDirty(false);
      setProblems(null);
      setMessage('Saved. The gateway applies the rules to the next call.');
    } catch (err) {
      if (!mounted.current) return;
      if (err instanceof ConsoleApiError && isRuleCode(err.code)) setServerCode(err.code);
      else setMessage(describeError(err));
      setAttempt((n) => n + 1);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  if (draft === null) {
    return (
      <section className="card servers" aria-labelledby="rules-h">
        <h2 id="rules-h">Approval rules</h2>
        {loadError !== '' ? (
          <p className="notice" role="alert">
            {loadError}
          </p>
        ) : (
          <p className="cap">Loading rules…</p>
        )}
      </section>
    );
  }

  const setRule = (key: number, patch: Partial<RuleRow>) =>
    change({ ...draft, rules: draft.rules.map((r) => (r.key === key ? { ...r, ...patch } : r)) });
  const summary: string[] = [];
  if (problems?.list !== undefined) summary.push(RULE_ERROR_TEXT[problems.list]);
  if (serverCode !== null) summary.push(RULE_ERROR_TEXT[serverCode]);
  if (problems !== null) {
    draft.rules.forEach((r, i) => {
      const e = problems.rules.get(r.key);
      if (e?.tool !== undefined) summary.push(`Rule ${i + 1}: ${RULE_ERROR_TEXT[e.tool]}`);
      if (e?.prefix !== undefined) summary.push(`Rule ${i + 1}: ${RULE_ERROR_TEXT[e.prefix]}`);
    });
    for (const n of NUMBER_FIELDS) {
      const c = problems.numbers[n.field];
      if (c !== undefined) summary.push(`${n.label}: ${RULE_ERROR_TEXT[c]}`);
    }
  }
  if (message !== '' && !message.startsWith('Saved')) summary.push(message);
  const failed = summary.length > 0;

  return (
    <section className="card servers" aria-labelledby="rules-h">
      <h2 id="rules-h">Approval rules</h2>
      <p className="cap">
        A call that matches a rule waits for your answer after both checks allow it. Nothing changes until you save.
      </p>
      <form className="console-form" onSubmit={(e) => void save(e)} noValidate aria-labelledby="rules-h">
        <div ref={summaryRef} tabIndex={-1} role={failed ? 'alert' : undefined} className={failed ? 'notice' : undefined}>
          {summary.length > 0 && (
            <ul className="plain-list">
              {summary.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          )}
        </div>
        {draft.rules.length === 0 && <p className="cap">No rules. No call waits for approval.</p>}
        {draft.rules.map((r, i) => {
          const e = problems?.rules.get(r.key);
          return (
            <fieldset key={r.key} className="header-row">
              <legend>Rule {i + 1}</legend>
              <label>
                Tool (alias/tool or alias/*)
                <input
                  value={r.tool}
                  onChange={(ev) => setRule(r.key, { tool: ev.target.value })}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={e?.tool !== undefined}
                  aria-describedby={e?.tool !== undefined ? `tool-err-${r.key}` : undefined}
                />
              </label>
              {e?.tool !== undefined && (
                <p id={`tool-err-${r.key}`} className="field-error">
                  {RULE_ERROR_TEXT[e.tool]}
                </p>
              )}
              <label>
                Resource prefix (optional)
                <input
                  value={r.prefix}
                  onChange={(ev) => setRule(r.key, { prefix: ev.target.value })}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={e?.prefix !== undefined}
                  aria-describedby={e?.prefix !== undefined ? `prefix-err-${r.key}` : undefined}
                />
              </label>
              {e?.prefix !== undefined && (
                <p id={`prefix-err-${r.key}`} className="field-error">
                  {RULE_ERROR_TEXT[e.prefix]}
                </p>
              )}
              <label className="check">
                <input type="checkbox" checked={r.preview} onChange={(ev) => setRule(r.key, { preview: ev.target.checked })} />
                Show a redacted preview of the arguments
              </label>
              <button
                type="button"
                className="plain-btn"
                onClick={() => change({ ...draft, rules: draft.rules.filter((x) => x.key !== r.key) })}
              >
                Remove rule {i + 1}
              </button>
            </fieldset>
          );
        })}
        <div className="form-actions">
          <button
            type="button"
            className="plain-btn"
            disabled={draft.rules.length >= RULE_LIMITS.maxRules}
            onClick={() => change({ ...draft, rules: [...draft.rules, { key: nextKey++, tool: '', prefix: '', preview: false }] })}
          >
            Add a rule
          </button>
        </div>
        {NUMBER_FIELDS.map((n) => {
          const c = problems?.numbers[n.field];
          const hintId = `${n.field}-hint`;
          const errId = `${n.field}-err`;
          return (
            <div key={n.field}>
              <label>
                {n.label}
                <input
                  type="text"
                  inputMode="numeric"
                  value={draft[n.field]}
                  onChange={(ev) => change({ ...draft, [n.field]: ev.target.value })}
                  autoComplete="off"
                  aria-invalid={c !== undefined}
                  aria-describedby={c !== undefined ? `${hintId} ${errId}` : hintId}
                />
              </label>
              <p id={hintId} className="cap">
                {n.hint}
              </p>
              {c !== undefined && (
                <p id={errId} className="field-error">
                  {RULE_ERROR_TEXT[c]}
                </p>
              )}
            </div>
          );
        })}
        <div className="form-actions">
          <button type="submit" className="plain-btn primary" disabled={busy}>
            Save rules
          </button>
        </div>
        <p className="status-line" role="status">
          {message.startsWith('Saved') ? message : dirty ? 'Unsaved changes.' : ''}
        </p>
      </form>
    </section>
  );
}
