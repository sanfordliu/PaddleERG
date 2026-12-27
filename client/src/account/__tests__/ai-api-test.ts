const mockMemory = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockMemory.get(key) ?? null,
    setItem: async (key: string, value: string) => void mockMemory.set(key, value),
    removeItem: async (key: string) => void mockMemory.delete(key),
    getAllKeys: async () => [...mockMemory.keys()],
  },
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));

import { Platform } from 'react-native';
import { useAuthStore } from '@/src/store/authStore';
import { accountApi } from '../api';

test('account AI helpers call the signed-in routes', async () => {
  Platform.OS = 'ios';
  useAuthStore.setState({
    tokens: {
      accessToken: 'token-user-1',
      idToken: '',
      refreshToken: 'r',
      expiresAt: Date.now() / 1000 + 3600,
      sub: 'user-1',
    },
  });
  const calls: { url: string; method: string }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET' });
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () =>
        JSON.stringify({
          available: false,
          consent: false,
          usage: {},
        }),
    } as Response;
  }) as typeof fetch;
  try {
    await accountApi.getAi('user-1');
    await accountApi.putAiConsent('user-1', true);
    await accountApi.deleteAi('user-1');
    await accountApi.listBandChanges('user-1');
    await accountApi.putBandChange('user-1', { kind: 'pace' });
    await accountApi.getStrava('user-1');
    await accountApi.clearStrava('user-1');
    await accountApi.uploadStrava('user-1', { tcx: '<TrainingCenterDatabase />' });
  } finally {
    globalThis.fetch = original;
  }
  expect(calls.map((c) => `${c.method} ${c.url}`).join('\n')).toContain('/api/ai');
});
