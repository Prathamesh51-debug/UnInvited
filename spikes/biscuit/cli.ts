// Spike CLI, run by `pnpm spike`: authorizes two reads with the attenuated invitation and prints one
// verdict line for each. It prints verdicts and failure details only, never a private key or a
// serialized token (Requirement 12.9). Importing biscuit-wasm prints "biscuit-wasm loading" first (E1).
import { SERVER, TOOL, authorizeRead, createSpikeTokens } from './scenario.ts';

const cases = [
  { path: '/case/42/notes.md', expected: 'ALLOW' },
  { path: '/hr/salaries.csv', expected: 'DENY' },
] as const;

const { attenuatedToken } = createSpikeTokens();
let ok = true;
for (const { path, expected } of cases) {
  const outcome = authorizeRead(attenuatedToken, path);
  console.log(
    outcome.verdict === 'ALLOW'
      ? `ALLOW  ${SERVER}/${TOOL} ${path}`
      : `DENY   ${SERVER}/${TOOL} ${path}  (${outcome.reason}: ${outcome.detail})`,
  );
  // Only a logic denial counts as the expected DENY: reason 'error' (parse, load, or limit failure) fails the run.
  ok &&= outcome.verdict === expected && (outcome.verdict === 'ALLOW' || outcome.reason === 'logic');
}
process.exitCode = ok ? 0 : 1;
