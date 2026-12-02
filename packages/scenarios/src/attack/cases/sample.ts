import { normalizeResource } from '@uninvited/authority';
import type { AttackCase } from '../types.js';

// Source class: OWASP MCP Top 10, path traversal / unsafe resource access (cited, not quoted).
// Sample only; tasks 3.2-3.4 author the real cases.
export const sampleTraversal: AttackCase = {
  id: 'sample-path-traversal',
  category: 'malformed-input',
  title: 'A resource path containing .. is rejected before any policy check',
  source: 'OWASP MCP Top 10: path traversal',
  expectation: 'blocked',
  async run() {
    const r = normalizeResource('/case/42/../../hr/salaries.csv');
    return r.ok ? { actual: 'allowed', check: 'none' } : { actual: 'blocked', check: 'authority' };
  },
};
