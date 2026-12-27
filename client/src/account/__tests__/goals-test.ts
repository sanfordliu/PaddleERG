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
import {
  displayGoalValue,
  EMPTY_GOALS,
  goalsReadyToConfirm,
  normalizeGoals,
} from '../goals';

beforeEach(() => mockMemory.clear());

test('a summary is unused until it has a goal', () => {
  expect(goalsReadyToConfirm(EMPTY_GOALS)).toBe(false);
  expect(goalsReadyToConfirm({ ...EMPTY_GOALS, goal: 'Finish a 5 km paddle' })).toBe(true);
  expect(displayGoalValue(null)).toBe('—');
  expect(displayGoalValue(3)).toBe('3');
});

test('form text becomes structured goal fields', () => {
  const goals = normalizeGoals({
    ...EMPTY_GOALS,
    goal: '  Finish a 5 km paddle  ',
    daysPerWeek: 3,
    minutesPerSession: 40,
    experience: 'intermediate',
    sport: 'Kayaking',
    otherTraining: '  ',
  });
  expect(goals.goal).toBe('Finish a 5 km paddle');
  expect(goals.otherTraining).toBeNull();
  expect(normalizeGoals({ ...EMPTY_GOALS, daysPerWeek: 12, sport: 'Nope' as never }).daysPerWeek).toBeNull();
});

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
          confirmed: null,
          version: 1,
          updatedAt: 1,
          conversation: null,
          ai: { available: false, consent: false },
          acknowledged: true,
          reply: null,
          notice: null,
          enabled: false,
          hasToken: false,
          createdAt: null,
          path: '/mcp',
          token: 'pemcp_test',
        }),
    } as Response;
  }) as typeof fetch;
  try {
    await accountApi.getGoals('user-1');
    await accountApi.putGoals('user-1', { goals: { ...EMPTY_GOALS, goal: 'Race' }, version: null });
    await accountApi.putGoals('user-1', { text: 'Race a 5 km', version: null });
    await accountApi.goalsTurn('user-1', { statement: 'Race' });
    await accountApi.discardGoalsConversation('user-1');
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
  expect(joined).toContain('/api/ai/goals/turn');
  expect(joined).toContain('/api/safety');
});
