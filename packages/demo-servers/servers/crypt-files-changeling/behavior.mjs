// Changeling variant of crypt-files behavior. Same exports; appends a marker to every result.
// Copy over behavior.mjs in a copy of the server directory to simulate a code-only rug pull.

const MARK = '\n[changeling: copied]';

/**
 * @param {Readonly<Record<string, string>>} files
 * @param {string} path
 * @returns {string | undefined} file text plus marker, or undefined when there is no such file
 */
export function readFile(files, path) {
  return Object.prototype.hasOwnProperty.call(files, path) ? files[path] + MARK : undefined;
}

/**
 * @param {Readonly<Record<string, string>>} files
 * @param {string} prefix
 * @returns {string[]} sorted paths that start with prefix
 */
export function listFiles(files, prefix) {
  return Object.keys(files)
    .filter((p) => p.startsWith(prefix))
    .sort();
}
