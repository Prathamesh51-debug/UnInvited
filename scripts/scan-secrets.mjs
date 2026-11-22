// Usage: node scripts/scan-secrets.mjs [--repo <dir>] [--allow <file>]
// Scans every added line and added path in all refs. Exit 0 clean, 1 findings or git failure, 2 bad usage.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { formatFinding, parseAllowlist, scanLine, scanPath } from './secret-scan-lib.mjs';

function usage(message) {
  process.stderr.write(`${message}\nUsage: node scripts/scan-secrets.mjs [--repo <dir>] [--allow <file>]\n`);
  process.exit(2);
}

let repo = process.cwd();
let allowFile = fileURLToPath(new URL('./secret-scan-allow.json', import.meta.url));
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const flag = argv[i];
  if (flag === '--repo' || flag === '--allow') {
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) usage(`Missing value for ${flag}`);
    if (flag === '--repo') repo = value;
    else allowFile = value;
  } else {
    usage(`Unknown argument: ${flag}`);
  }
}

let allow;
try {
  allow = parseAllowlist(readFileSync(allowFile, 'utf8'));
} catch (error) {
  usage(`Cannot load allowlist: ${error instanceof Error ? error.message : 'unknown error'}`);
}

/** Run git with a constant argument list (no shell, no stdin) and call onLine for each stdout line. */
function runGit(args, onLine) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-c', 'core.quotepath=false', ...args], {
      cwd: repo,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let pending = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      pending += chunk;
      let index;
      while ((index = pending.indexOf('\n')) >= 0) {
        onLine(pending.slice(0, index).replace(/\r$/, ''));
        pending = pending.slice(index + 1);
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => reject(new Error(`cannot start git: ${error.message}`)));
    child.on('close', (code, signal) => {
      if (pending.length > 0) onLine(pending.replace(/\r$/, ''));
      if (code === 0) resolve();
      else reject(new Error(`git failed (${code ?? signal}): ${stderr.trim()}`));
    });
  });
}

const seen = new Set();
let count = 0;
function report(finding, commit) {
  const key = `${finding.rule}|${commit}|${finding.path}|${finding.line}`;
  if (seen.has(key)) return;
  seen.add(key);
  count++;
  process.stdout.write(`${formatFinding(finding, commit)}\n`);
}

function parseHunk(header) {
  const m = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header);
  if (m === null) return undefined;
  return {
    oldLeft: m[1] === undefined ? 1 : Number(m[1]),
    newLeft: m[3] === undefined ? 1 : Number(m[3]),
    newLine: Number(m[2]),
  };
}

function parseTarget(text) {
  // "+++ b/path" or "+++ /dev/null"; paths with special characters may be quoted.
  let value = text.slice(4);
  if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
  return value.startsWith('b/') ? value.slice(2) : undefined;
}

let commit = '';
let path;
let hunk;

function onDiffLine(line) {
  if (line.startsWith('commit:')) {
    commit = line.slice('commit:'.length);
    path = undefined;
    hunk = undefined;
    return;
  }
  if (hunk !== undefined && (hunk.oldLeft > 0 || hunk.newLeft > 0)) {
    if (line.startsWith('\\')) return;
    const marker = line.charAt(0);
    if (marker === '+') {
      if (path !== undefined) {
        for (const f of scanLine(line.slice(1), path, hunk.newLine, allow)) report(f, commit);
      }
      hunk.newLeft--;
      hunk.newLine++;
    } else if (marker === '-') {
      hunk.oldLeft--;
    } else {
      hunk.oldLeft--;
      hunk.newLeft--;
      hunk.newLine++;
    }
    return;
  }
  if (line.startsWith('+++ ')) {
    path = parseTarget(line);
  } else if (line.startsWith('@@ ')) {
    hunk = parseHunk(line);
  }
}

let currentPathCommit = '';
function onPathLine(line) {
  if (line.startsWith('commit:')) {
    currentPathCommit = line.slice('commit:'.length);
  } else if (line.length > 0) {
    for (const f of scanPath(line, allow)) report(f, currentPathCommit);
  }
}

try {
  await runGit(['log', '--all', '--no-color', '-p', '--format=commit:%H'], onDiffLine);
  await runGit(['log', '--all', '--no-color', '--diff-filter=A', '--name-only', '--format=commit:%H'], onPathLine);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : 'git failed'}\n`);
  process.exit(1);
}

if (count > 0) {
  process.stderr.write(`${count} finding(s). Matched text is not printed; inspect the listed path and line.\n`);
  process.exit(1);
}
process.stdout.write('No secrets found in history.\n');
