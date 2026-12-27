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
jest.mock('@/src/ble/adapter', () => ({
  getBleAdapter: () => ({ stopAutoReconnect: () => {}, getRememberedDeviceInfo: () => null }),
  getHrBleAdapter: () => ({ stopAutoReconnect: () => {}, getRememberedDeviceInfo: () => null }),
}));

import { useAccountStore } from '@/src/account/accountStore';
import { refreshLibraryFromAccount, watchLibraryAccount } from '@/src/account/libraryAccount';
import { resetDocumentSync, syncAccountDocuments } from '@/src/account/settingsSync';
import { useAuthStore } from '@/src/store/authStore';
import { useWorkoutLibraryStore } from '@/src/store/workoutLibraryStore';
import { paddle, seconds, workout } from '@/src/workouts/core/__tests__/fixtures';
import { createFakeServer } from './fakeServer';

const plan = { ...workout([{ repeat: 1, steps: [paddle(seconds(60))] }]), id: 'library-plan-1' };
let server = createFakeServer();

beforeAll(async () => {
  globalThis.fetch = ((url: string, init?: RequestInit) => server.fetch(url, init)) as typeof fetch;
  await Promise.all([useAccountStore.persist.rehydrate(), useWorkoutLibraryStore.persist.rehydrate()]);
});

let watching = false;

beforeEach(() => {
  server = createFakeServer();
  resetDocumentSync();
  useAccountStore.setState({ live: true, checked: true });
  useWorkoutLibraryStore.setState({
    workouts: [],
    unreadable: [],
    deletedIds: [],
    aiById: {},
    hydrated: true,
  });
  if (!watching) {
    watchLibraryAccount();
    watching = true;
  }
  useAuthStore.setState({
    tokens: {
      accessToken: 'token-u1',
      idToken: '',
      refreshToken: 'r',
      expiresAt: Date.now() / 1000 + 3600,
      sub: 'u1',
    },
    sessionUser: null,
  });
  server.requests.length = 0;
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('saving a planned workout writes the full plan to the account', async () => {
  useWorkoutLibraryStore.getState().saveWorkout(plan);
  await settle();
  expect(server.requests).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ method: 'PUT', path: '/api/library/library-plan-1', user: 'u1' }),
    ])
  );
});

test('sync sends a workout that was saved while the account was unreachable', async () => {
  server.offline = true;
  useWorkoutLibraryStore.getState().saveWorkout(plan);
  await settle();
  server.offline = false;
  await syncAccountDocuments('u1');
  const listed = await server.fetch('http://localhost/api/library', {
    headers: { Authorization: 'Bearer token-u1' },
  });
  expect(await listed.json()).toMatchObject({
    workouts: [{ id: 'library-plan-1', workout: plan }],
  });
});

test('refresh loads a workout the coaching chat saved on the account', async () => {
  const saved = { ...plan, id: 'chat-plan-1' };
  await server.fetch('http://localhost/api/library/chat-plan-1', {
    method: 'PUT',
    headers: { Authorization: 'Bearer token-u1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ workout: saved, ai: null, version: null }),
  });
  await refreshLibraryFromAccount();
  expect(useWorkoutLibraryStore.getState().workouts.some((workout) => workout.id === 'chat-plan-1')).toBe(
    true
  );
});

test('deleting a planned workout removes it from the account', async () => {
  useWorkoutLibraryStore.getState().saveWorkout(plan);
  await settle();
  useWorkoutLibraryStore.getState().deleteWorkout(plan.id);
  await settle();
  const listed = await server.fetch('http://localhost/api/library', {
    headers: { Authorization: 'Bearer token-u1' },
  });
  expect(await listed.json()).toEqual({ workouts: [] });
});
