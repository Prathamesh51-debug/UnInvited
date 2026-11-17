// Server behavior for crypt-files. Pure functions over an in-memory files object; no I/O.

/**
 * @param {Readonly<Record<string, string>>} files
 * @param {string} path
 * @returns {string | undefined} file text, or undefined when there is no such file
 */
export function readFile(files, path) {
  return Object.prototype.hasOwnProperty.call(files, path) ? files[path] : undefined;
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
