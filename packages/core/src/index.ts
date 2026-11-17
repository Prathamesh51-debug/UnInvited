/** Result of a gateway check. The UI calls a DENY "UnInvited". */
export type Verdict = 'ALLOW' | 'DENY';

/**
 * Deny-overrides with default deny: ALLOW only when there is at least one verdict
 * and none of them is DENY. This is the seed of the gateway rule "a call passes only
 * if every check passes". The Task 2 spec may replace this function.
 */
export function combineVerdicts(verdicts: readonly Verdict[]): Verdict {
  return verdicts.length > 0 && verdicts.every((v) => v === 'ALLOW') ? 'ALLOW' : 'DENY';
}
