export { canonicalize, CanonicalizeError } from './canonicalize.js';
export type { Json } from './canonicalize.js';
export { fingerprintTool, diffTools, FINGERPRINT_FIELDS } from './fingerprint.js';
export type { Fingerprint, FingerprintField, FieldChange, ToolDefinition } from './fingerprint.js';
export { scanTool, scanString, walkJson, MAX_DESCRIPTION_LENGTH, MAX_EXCERPT_LENGTH } from './risk-scan.js';
export type { RiskSeverity, RiskRuleId, RiskFinding, ScanResult } from './risk-scan.js';
export { detectSecrets, SECRET_LIMITS } from './secret-scan.js';
export type { SecretFinding, SecretRule, SecretScanResult } from './secret-scan.js';
export { stripHiddenText, mapStrings, mapStringsStrict } from './hidden-text.js';
export { defuseLinks, defuseLinksChecked } from './link-defuse.js';
export type { LinkMode, LinkDefuseResult } from './link-defuse.js';
export { serverIdentity } from './server-identity.js';
export type {
  FileDigest,
  ServerSpec,
  IdentityReason,
  ServerIdentityResult,
} from './server-identity.js';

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
