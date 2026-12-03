import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  start: vi.fn<() => Promise<void>>(),
  connect: vi.fn<() => Promise<void>>(),
  close: vi.fn<() => Promise<void>>(),
  closeWebhooks: vi.fn<() => Promise<void>>(),
}));

vi.mock('@modelcontextprotocol/server/stdio', () => ({ StdioServerTransport: class {} }));
vi.mock('node:fs/promises', () => ({ readFile: async () => '{}' }));
vi.mock('../src/config.js', () => ({ ConfigError: Error, loadConfig: async () => ({}) }));
vi.mock('../src/audit.js', () => ({ createFileAuditSink: () => ({}) }));
vi.mock('../src/authority-check.js', () => ({ setupAuthority: async () => undefined }));
vi.mock('../src/proxy.js', () => ({
  createGateway: () => ({ start: mocks.start, connect: mocks.connect, close: mocks.close }),
}));
vi.mock('../src/webhooks/attach.js', () => ({
  startLocalWebhooks: async () => ({ close: mocks.closeWebhooks }),
}));

import { runServe } from '../src/serve.js';

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

describe('stdio gateway lifecycle', () => {
  it('closes partially started resources on startup failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.start.mockRejectedValue(new Error('startup failed'));
    mocks.close.mockResolvedValue();
    mocks.closeWebhooks.mockResolvedValue();

    expect(await runServe([])).toBe(1);
    expect(mocks.connect).not.toHaveBeenCalled();
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.closeWebhooks).toHaveBeenCalledTimes(1);
  });

  it('closes resources and removes listeners when stdio connection fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.start.mockResolvedValue();
    mocks.connect.mockRejectedValue(new Error('stdio failed'));
    mocks.close.mockResolvedValue();
    mocks.closeWebhooks.mockRejectedValue(new Error('webhook cleanup failed'));
    const listenerCounts = () => [
      process.listenerCount('SIGINT'),
      process.listenerCount('SIGTERM'),
      process.stdin.listenerCount('end'),
    ];
    const original = listenerCounts();

    expect(await runServe([])).toBe(1);
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.closeWebhooks).toHaveBeenCalledTimes(1);
    expect(listenerCounts()).toEqual(original);
  });
});
