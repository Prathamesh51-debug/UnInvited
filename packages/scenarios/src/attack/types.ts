export type AttackCategory =
  | 'identity'
  | 'authority'
  | 'narrowing'
  | 'session'
  | 'budget'
  | 'approval'
  | 'workspace'
  | 'ssrf'
  | 'webhook'
  | 'injection'
  | 'malformed-input'
  | 'expected-miss';

/**
 * What the case declares. `blocked`: the gateway must deny. `allowed`: the call must go through.
 * `expected-miss`: a documented gap; the attack is known to get through, so the actual result is `allowed`.
 */
export type AttackExpectation = 'blocked' | 'allowed' | 'expected-miss';

/** What a case observed. `error` means the case threw; it never matches any expectation. */
export type AttackActual = 'blocked' | 'allowed' | 'error';

/** The check responsible for the outcome. */
export type AttackCheck = 'identity' | 'authority' | 'approval' | 'scanner' | 'policy' | 'none';

export interface AttackRunContext {
  /** Fresh temp directory, unique to this case, removed after it runs. */
  dir: string;
  /** Subdirectory of `dir` for root keys. */
  keyDir: string;
}

export interface AttackOutcome {
  actual: 'blocked' | 'allowed';
  /** The check that fired (or `none` when nothing blocked the call). */
  check: AttackCheck;
  /** Free text for humans. Never part of a report row, so it may vary between runs. */
  detail?: string;
}

export interface AttackCase {
  /** Kebab-case, unique within a suite. */
  id: string;
  category: AttackCategory;
  title: string;
  /** Public source class the case models (OWASP MCP Top 10 item, Invariant Labs class), cited not copied. */
  source: string;
  expectation: AttackExpectation;
  run(ctx: AttackRunContext): Promise<AttackOutcome>;
}

export interface AttackRow {
  id: string;
  category: AttackCategory;
  expectation: AttackExpectation;
  actual: AttackActual;
  check: AttackCheck;
  matched: boolean;
}

export interface AttackReport {
  rows: AttackRow[];
  allMatched: boolean;
}
