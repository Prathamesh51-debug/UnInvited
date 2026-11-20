import { describe, it, expect } from 'vitest';
import { setSecurityHeaders } from '../src/headers.js';

function collect(hsts: boolean): Map<string, string> {
  const h = new Map<string, string>();
  setSecurityHeaders({ setHeader: (k: string, v: unknown) => (h.set(k, String(v)), undefined as never) }, { hsts });
  return h;
}

describe('setSecurityHeaders', () => {
  it('sets the four headers and the CSP directives', () => {
    const h = collect(false);
    const csp = h.get('Content-Security-Policy') ?? '';
    for (const d of ["default-src 'self'", "script-src 'self'", "style-src 'self'", "frame-ancestors 'none'"]) expect(csp).toContain(d);
    expect(h.get('X-Content-Type-Options')).toBe('nosniff');
    expect(h.get('Referrer-Policy')).toBe('no-referrer');
    expect(h.get('X-Frame-Options')).toBe('DENY');
    expect(h.has('Strict-Transport-Security')).toBe(false);
  });

  it('adds HSTS only when asked', () => {
    expect(collect(true).get('Strict-Transport-Security')).toBe('max-age=31536000');
  });
});
