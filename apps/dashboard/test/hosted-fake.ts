import type { HostedApi } from '../src/console/hosted/hostedApi';

export const KEY = 'uiw1.abc.SECRETSECRET';

export function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

export function fakeHostedApi(overrides: Partial<HostedApi> = {}): HostedApi {
  return {
    status: async () => ({ hosted: true, ephemeral: true, tracker: false }),
    createWorkspace: async () => ({ id: 'abc', key: KEY }),
    checkKey: async (k) => k === KEY,
    rotateKey: async () => 'uiw1.abc.NEWNEWNEW',
    ...overrides,
  };
}
