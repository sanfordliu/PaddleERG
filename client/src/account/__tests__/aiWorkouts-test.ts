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
import { parseLibraryAi } from '@/src/store/workoutLibraryStore';
import { accountApi } from '../api';

beforeEach(() => mockMemory.clear());

test('library AI metadata needs a draft and an edited flag', () => {
  expect(parseLibraryAi(null)).toBeNull();
  expect(
    parseLibraryAi({
      draft: {
        blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 600 }] }],
        why: 'Easy work.',
      },
      edited: false,
      thresholdPaceSecondsPer500m: 150,
    })
  ).toMatchObject({ edited: false, thresholdPaceSecondsPer500m: 150 });
});

test('generate workouts calls the signed-in route', async () => {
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
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    calls.push(String(url));
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () => JSON.stringify({ workouts: [], fallback: false, notice: null }),
    } as Response;
  }) as typeof fetch;
  try {
    await accountApi.chat('user-1', { intent: 'workout', messages: [{ role: 'user', text: 'Easy session' }] });
    await accountApi.generateWorkouts('user-1');
  } finally {
    globalThis.fetch = original;
  }
  expect(calls.join('\n')).toContain('/api/ai/chat');
  expect(calls.join('\n')).toContain('/api/ai/workouts/generate');
});

test('choose today calls the signed-in route', async () => {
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
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    calls.push(String(url));
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () =>
        JSON.stringify({
          restOnly: false,
          medicalHelp: false,
          workout: null,
          label: 'A',
          reason: 'Easy today.',
          source: 'code',
          fallback: true,
          notice: null,
          shortlist: [],
        }),
    } as Response;
  }) as typeof fetch;
  try {
    await accountApi.chooseTodayWorkout('user-1', {
      feeling: 'good',
      otherTraining: 'none',
      workoutIds: ['builtin-easy-20'],
    });
  } finally {
    globalThis.fetch = original;
  }
  expect(calls.join('\n')).toContain('/api/ai/workouts/today');
});
