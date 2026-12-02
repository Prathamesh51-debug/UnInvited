/** Reason codes that mean "not who you invited", with a plain-words explanation. */
const REASON_TEXT: Record<string, string> = {
  identity_mismatch: 'The server is not the one you approved.',
  tool_changed: 'The tool changed since you approved it.',
  tool_quarantined: 'The tool is quarantined until you approve it again.',
};

const FALLBACK_TEXT = 'The tool does not match what you approved.';

/** The first known "not who you invited" code in a reason string (audit rows join codes with commas). */
export function stampReason(reason: string | undefined): string | undefined {
  if (reason === undefined) return undefined;
  return reason.split(/[,\s]+/).find((r) => Object.hasOwn(REASON_TEXT, r));
}

/** Whether a live or audit event deserves a stamped card. */
export function isStampedEvent(kind: string, reason: string | undefined): boolean {
  return kind === 'tool_quarantined' || (kind === 'call_denied' && stampReason(reason) !== undefined);
}

export function QuarantineStamp({
  tool,
  alias,
  reason,
}: {
  /** Tool name, when the event or card is about one tool. */
  tool?: string | undefined;
  alias?: string | undefined;
  /** A reason code. Unknown or missing codes get a generic sentence. */
  reason?: string | undefined;
}) {
  const code = stampReason(reason);
  const text = code === undefined ? FALLBACK_TEXT : (REASON_TEXT[code] ?? FALLBACK_TEXT);
  const subject = [alias, tool].filter((s): s is string => s !== undefined && s !== '').join(' / ');
  return (
    <div className="stamp-card" role="group" aria-label={`Not who you invited${subject === '' ? '' : `: ${subject}`}. ${text}`}>
      <p className="stamp-mark">Not who you invited</p>
      {subject !== '' && (
        <p className="stamp-subject">
          <code>{subject}</code>
        </p>
      )}
      <p className="stamp-reason">{text}</p>
      {code !== undefined && (
        <p className="stamp-code">
          Reason code: <code>{code}</code>
        </p>
      )}
    </div>
  );
}
