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
import {
  acceptCoachingDisclaimer,
  COACHING_AI_DISCLAIMER,
  isCoachingDisclaimerAccepted,
} from '../coachingDisclaimer';

beforeEach(() => mockMemory.clear());

function signIn() {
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
}

test('the disclaimer keeps what Coaching AI sends and the US regions', () => {
  expect(COACHING_AI_DISCLAIMER).toContain('your goal in your own words');
  expect(COACHING_AI_DISCLAIMER).toContain('US East (N. Virginia)');
  expect(COACHING_AI_DISCLAIMER).toContain('Ohio or Oregon');
});

test('acceptance is read from and written to account settings', async () => {
  signIn();
  const puts: unknown[] = [];
  let accepted = false;
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (String(url).includes('/api/settings') && method === 'GET') {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () =>
          JSON.stringify(
            accepted
              ? { version: 2, updatedAt: 2, data: { shareOnSave: false, coachingAiDisclaimerAccepted: true } }
              : { version: 1, updatedAt: 1, data: { shareOnSave: false, stravaSportType: 'Rowing' } }
          ),
      } as Response;
    }
    if (String(url).includes('/api/settings') && method === 'PUT') {
      puts.push(JSON.parse(String(init?.body)));
      accepted = true;
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () => JSON.stringify({ version: 2, updatedAt: 2 }),
      } as Response;
    }
    return { ok: true, status: 200, headers: new Headers(), text: async () => '{}' } as Response;
  }) as typeof fetch;
  try {
    expect(await isCoachingDisclaimerAccepted('user-1')).toBe(false);
    await acceptCoachingDisclaimer('user-1');
    expect(puts).toEqual([
      {
        shareOnSave: false,
        stravaSportType: 'Rowing',
        coachingAiDisclaimerAccepted: true,
        version: 1,
      },
    ]);
    expect(await isCoachingDisclaimerAccepted('user-1')).toBe(true);
  } finally {
    globalThis.fetch = original;
  }
});
