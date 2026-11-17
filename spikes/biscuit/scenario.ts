// Biscuit spike scenario (throwaway). Every API call follows spikes/biscuit/EVIDENCE.md, entry E1.
// Request values reach Datalog only as tagged-template parameters: `${value}` is written bare and
// becomes a `{param_i}` placeholder that is bound after parsing, never spliced text (security invariant 10).
import { Biscuit, KeyPair, SignatureAlgorithm, authorizer, biscuit, block } from '@biscuit-auth/biscuit-wasm';
import type { PublicKey } from '@biscuit-auth/biscuit-wasm';

export const SERVER = 'crypt-files';
export const TOOL = 'read_file';
export const ROOT_PREFIX = '/case/';
export const CASE_PREFIX = '/case/42/';

/** Longest DENY detail text, so a large Biscuit error cannot flood the output. */
const MAX_DETAIL_LENGTH = 300;

/**
 * Time budget for the checks and policies (risk R11). Plain authorize() allows 20 ms, and the first
 * authorization in a process took about 22 ms on Node 24.11.1, so it failed with { RunLimit: "Timeout" }.
 * Later calls take about 0.05 ms. Facts and iterations keep their defaults (1000 and 100). See E2.
 */
const AUTHORIZE_LIMITS = { max_time_micro: 1_000_000 } as const;

export interface SpikeTokens {
  readonly rootPublicKey: PublicKey;
  /** Authority block only: right("crypt-files", "read_file", "/case/"). */
  readonly rootToken: Biscuit;
  /** Authority block plus the /case/42/ check, after a base64 hand-off verified with the root public key. */
  readonly attenuatedToken: Biscuit;
}

export type AuthzOutcome =
  | { readonly verdict: 'ALLOW'; readonly policyIndex: number }
  | { readonly verdict: 'DENY'; readonly reason: 'logic' | 'error'; readonly detail: string };

/** Creates the spike invitations. The key pair exists only in memory; nothing is printed or written. */
export function createSpikeTokens(): SpikeTokens {
  const root = new KeyPair(SignatureAlgorithm.Ed25519);
  const rootToken = biscuit`right(${SERVER}, ${TOOL}, ${ROOT_PREFIX});`.build(root.getPrivateKey());
  // appendBlock borrows rootToken, so the root token stays usable (for example in withForgedRight).
  const narrowed = rootToken.appendBlock(block`check if resource($path), $path.starts_with(${CASE_PREFIX});`);
  // Simulate handing the invitation to another agent: serialize, then parse it and verify the signatures.
  const attenuatedToken = Biscuit.fromBase64(narrowed.toBase64(), root.getPublicKey());
  return { rootPublicKey: root.getPublicKey(), rootToken, attenuatedToken };
}

/** Appends a block that claims a broader right. Used only to show that the claim is ignored. */
export function withForgedRight(token: Biscuit, prefix: string): Biscuit {
  return token.appendBlock(block`right(${SERVER}, ${TOOL}, ${prefix});`);
}

/** Fail-closed: never throws. Any thrown value becomes DENY, classified as logic or error. */
export function authorizeRead(token: Biscuit, path: string): AuthzOutcome {
  try {
    // The builder type is left to inference: biscuit.d.ts declares the name AuthorizerBuilder twice (E1).
    const policyIndex = authorizer`
      server(${SERVER});
      tool(${TOOL});
      resource(${path});
      allow if right($server, $tool, $prefix), server($server), tool($tool),
               resource($path), $path.starts_with($prefix);
      deny if true;
    `.buildAuthenticated(token).authorizeWithLimits(AUTHORIZE_LIMITS);
    return { verdict: 'ALLOW', policyIndex };
  } catch (error: unknown) {
    return { verdict: 'DENY', reason: isLogicFailure(error) ? 'logic' : 'error', detail: describeError(error) };
  }
}

/**
 * authorize() throws a plain object (serde's externally tagged form of the biscuit-auth error), not an
 * Error. Biscuit evaluated the request and refused it exactly when that object is
 * { FailedLogic: { Unauthorized: ... } } or { FailedLogic: { NoMatchingPolicy: ... } }. Everything else
 * (parse errors, run limits, bare-string variants, a WebAssembly.RuntimeError from a panic) is 'error'.
 */
function isLogicFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('FailedLogic' in error)) return false;
  const logic: unknown = error.FailedLogic;
  return typeof logic === 'object' && logic !== null && ('Unauthorized' in logic || 'NoMatchingPolicy' in logic);
}

/** One short line describing a thrown value. Never throws. */
function describeError(error: unknown): string {
  let text: string;
  try {
    if (error instanceof Error) {
      text = `${error.name}: ${error.message}`;
    } else {
      const json: string | undefined = JSON.stringify(error);
      text = json ?? String(error);
    }
  } catch {
    // JSON.stringify throws on BigInt values and cycles, and String() can throw on exotic objects.
    text = 'thrown value could not be printed';
  }
  return text.length > MAX_DETAIL_LENGTH ? `${text.slice(0, MAX_DETAIL_LENGTH)}...` : text;
}
