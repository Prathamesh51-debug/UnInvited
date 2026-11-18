import { describe, expect, it, vi } from 'vitest';

describe('loadBiscuit', () => {
  it('keeps start-up output off stdout, restores writers, and caches the promise', async () => {
    vi.resetModules();
    const { loadBiscuit } = await import('../src/biscuit-loader.js');
    const origLog = console.log;
    const origOut = process.stdout.write;
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const spiedOut = process.stdout.write;
    const spiedLog = console.log;
    try {
      const first = loadBiscuit();
      const second = loadBiscuit();
      expect(second).toBe(first);
      const mod = await first;
      expect(typeof mod.KeyPair).toBe('function');
      expect(out).not.toHaveBeenCalled();
      const stderrText = err.mock.calls.map((c) => String(c[0])).join('');
      expect(stderrText).toContain('biscuit-wasm loading');
      expect(process.stdout.write).toBe(spiedOut);
      expect(console.log).toBe(spiedLog);
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
    expect(process.stdout.write).toBe(origOut);
    expect(console.log).toBe(origLog);
  });

  it('restores writers and throws LoaderError when the importer fails', async () => {
    const { importWithRedirect, LoaderError } = await import('../src/biscuit-loader.js');
    const origLog = console.log;
    const origOut = process.stdout.write;
    const boom = new Error('boom');
    const failing = importWithRedirect(() => Promise.reject(boom));
    await expect(failing).rejects.toBeInstanceOf(LoaderError);
    await expect(failing).rejects.toMatchObject({ cause: boom });
    expect(process.stdout.write).toBe(origOut);
    expect(console.log).toBe(origLog);
  });
});
