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

beforeEach(() => mockMemory.clear());

test('account goal helpers call the signed-in routes', async () => {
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
          text: 'Race a 5 km',
          textVersion: 1,
          textUpdatedAt: 1,
          version: 1,
          updatedAt: 1,
          ai: { available: false, consent: false },
          acknowledged: true,
          enabled: false,
          hasToken: false,
          createdAt: null,
          path: '/mcp',
          token: 'pemcp_test',
          plan: null,
          activeId: null,
          plans: [],
          id: 'proposed1',
          workout: { id: 'proposed1', name: 'Easy 20:00' },
        }),
    } as Response;
  }) as typeof fetch;
  try {
    await accountApi.getGoals('user-1');
    await accountApi.putGoals('user-1', { text: 'Race a 5 km', version: null });
    await accountApi.getPlan('user-1');
    await accountApi.listPlans('user-1');
    await accountApi.getSavedPlan('user-1', 'plan-1');
    await accountApi.activatePlan('user-1', 'plan-1');
    await accountApi.deletePlan('user-1', 'plan-1');
    await accountApi.acceptPlan('user-1');
    await accountApi.advancePlan('user-1', 'plansession1');
    await accountApi.saveProposedWorkout('user-1');
    await accountApi.getSafety('user-1');
    await accountApi.putSafety('user-1');
    await accountApi.getMcp('user-1');
    await accountApi.putMcp('user-1', true);
    await accountApi.createMcpToken('user-1');
    await accountApi.revokeMcpToken('user-1');
  } finally {
    globalThis.fetch = original;
  }
  const joined = calls.map((c) => `${c.method} ${c.url}`).join('\n');
  expect(joined).toContain('/api/goals');
  expect(joined).toContain('/api/plan');
  expect(joined).toContain('/api/plans');
  expect(joined).toContain('/api/ai/workouts/save');
  expect(joined).toContain('/api/safety');
  expect(joined).not.toContain('/api/ai/goals');
  expect(joined).not.toContain('/api/ai/workouts/generate');
});
