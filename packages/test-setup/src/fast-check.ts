import fc from 'fast-check';

export const DEFAULT_NUM_RUNS = 100;
const CANONICAL_POSITIVE_INT = /^[1-9][0-9]*$/;

/** Parses FC_NUM_RUNS. Unset or empty gives the default; anything non-canonical throws. */
export function resolveNumRuns(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_NUM_RUNS;
  const n = Number(raw);
  if (!CANONICAL_POSITIVE_INT.test(raw) || !Number.isSafeInteger(n)) {
    throw new Error(`FC_NUM_RUNS must be a positive integer such as 100, got "${raw}"`);
  }
  return n;
}

fc.configureGlobal({ numRuns: resolveNumRuns(process.env.FC_NUM_RUNS) });
