import { Fragment } from 'react';
import type { AuditView, TraceStep } from '@uninvited/scenarios/trace';

interface DiffEntry {
  key: string;
  tool: string;
  diff: NonNullable<AuditView['diff']>;
}

/** The full tool name as the agent saw it (`crypt__read_file`), from the audit entry's alias and tool. */
function toolName(entry: AuditView): string {
  if (entry.alias && entry.tool) return `${entry.alias}__${entry.tool}`;
  return entry.tool ?? entry.alias ?? 'unknown tool';
}

/** Every audit entry in the run that carries a non-empty diff, in step order. */
function diffEntries(steps: TraceStep[]): DiffEntry[] {
  const out: DiffEntry[] = [];
  for (const step of steps) {
    step.audit.forEach((entry, i) => {
      if (entry.diff && entry.diff.length > 0) {
        out.push({ key: `${step.index}-${i}`, tool: toolName(entry), diff: entry.diff });
      }
    });
  }
  return out;
}

/**
 * The "Not who you invited" card (port map rows D1 to D4). Tool descriptions come from upstream
 * servers and may be hostile, so every value is a React text child and is never parsed as HTML.
 */
export function DiffPanel({ steps }: { steps: TraceStep[] }) {
  const entries = diffEntries(steps);
  return (
    <section className="card diff">
      <span className="up" aria-hidden="true"></span>
      <h2>Not who you invited (fingerprint changed)</h2>
      {entries.length === 0 ? (
        <p className="cap diff-empty">No tool has changed since you approved it.</p>
      ) : (
        entries.map((entry) => (
          <Fragment key={entry.key}>
            <p className="diff-tool">
              Tool: <code>{entry.tool}</code>
            </p>
            <table className="diff-table">
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Invited version</th>
                  <th>Current version</th>
                </tr>
              </thead>
              <tbody>
                {entry.diff.map((d, i) => (
                  <tr key={`${d.field}-${i}`}>
                    <td>
                      <code>{d.field}</code>
                    </td>
                    <td className="old">{d.before}</td>
                    <td className="new">{d.after}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Fragment>
        ))
      )}
    </section>
  );
}
